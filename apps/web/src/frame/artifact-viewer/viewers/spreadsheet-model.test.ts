import { describe, expect, it } from "vite-plus/test";

import {
  cellText,
  columnName,
  columnStarts,
  delimitedOf,
  editedWorkbook,
  gridWindow,
  jsonOf,
  loadExcelJs,
  readXlsx,
  rowOrder,
  sheetFromText,
  valueOfInput,
  xlsxOf,
  xlsxWithEdits,
} from "./spreadsheet-model.ts";
import type { CellValue } from "./spreadsheet-model.ts";

/** A budget as a CSV file writes it, a quoted field holding a comma and a quote. */
const budget =
  'Item,Cost,Note\r\nDesk,120,"Oak, ""large"""\r\nChair,45,\r\nLamp,9.5,Brass';

/** `bytes` as the ArrayBuffer a fetch hands over. */
const bufferOf = (bytes: Uint8Array): ArrayBuffer =>
  new Uint8Array(bytes).buffer;

describe("sheets read from text", () => {
  it("reads a CSV file's rows, quoting and empty cells as RFC 4180 writes them, and a TSV by its tabs", () => {
    const sheet = sheetFromText(budget, "Budget");
    const tabs = sheetFromText("Name\tTeam\nAda\tFinance", "People", "\t");

    expect({ rows: sheet.rows, tabs: tabs.rows }).toStrictEqual({
      rows: [
        ["Item", "Cost", "Note"],
        ["Desk", "120", 'Oak, "large"'],
        ["Chair", "45", null],
        ["Lamp", "9.5", "Brass"],
      ],
      tabs: [
        ["Name", "Team"],
        ["Ada", "Finance"],
      ],
    });
  });

  it("reads a Markdown table, rows of different widths as wide as the widest, and other text a line a row", () => {
    const markdown = sheetFromText(
      "| Item | Cost |\n| --- | ---: |\n| Desk | 120 |",
      "Table"
    );
    const ragged = sheetFromText("a,b,c\nd", "Ragged");
    const lines = sheetFromText("First line\n\nSecond line", "Notes");

    expect({
      markdown: markdown.rows,
      ragged: ragged.rows,
      widths: ragged.widths.length,
      lines: lines.rows,
    }).toStrictEqual({
      markdown: [
        ["Item", "Cost"],
        ["Desk", "120"],
      ],
      ragged: [
        ["a", "b", "c"],
        ["d", null, null],
      ],
      widths: 3,
      lines: [["First line"], ["Second line"]],
    });
  });
});

describe("the grid's order and words", () => {
  const rows: CellValue[][] = [
    ["Item", "Cost"],
    ["Desk", 120],
    ["chair", 45],
    ["Lamp", null],
    ["Bench", 9.5],
  ];

  it("names columns by their letters, past Z too", () => {
    expect([0, 25, 26, 51, 701, 702].map(columnName)).toStrictEqual([
      "A",
      "Z",
      "AA",
      "AZ",
      "ZZ",
      "AAA",
    ]);
  });

  it("sorts by a column each way with the head kept first and empty cells last, and filters by any cell's words", () => {
    expect({
      up: rowOrder(rows, { sort: { column: 1, direction: "asc" } }),
      down: rowOrder(rows, { sort: { column: 1, direction: "desc" } }),
      byName: rowOrder(rows, { sort: { column: 0, direction: "asc" } }),
      found: rowOrder(rows, { query: "CHAIR" }),
      noHead: rowOrder(rows, { head: false, query: "desk" }),
    }).toStrictEqual({
      up: [0, 4, 2, 1, 3],
      down: [0, 1, 2, 4, 3],
      byName: [0, 4, 2, 1, 3],
      found: [0, 2],
      noHead: [1],
    });
  });

  it("reads what a person types as a value, and shows each value as its words", () => {
    expect({
      typed: ["", " 42 ", "-1.5e3", "true", "Desk", "12 desks"].map(
        valueOfInput
      ),
      shown: [null, 3, true, false, "a"].map(cellText),
    }).toStrictEqual({
      typed: [null, 42, -1500, true, "Desk", "12 desks"],
      shown: ["", "3", "TRUE", "FALSE", "a"],
    });
  });

  it("draws only the rows and columns in view and a few round them", () => {
    const starts = columnStarts([100, 100, 100, 100, 100, 100, 100, 100]);

    expect({
      starts: starts.at(-1),
      top: gridWindow({
        rows: 1000,
        rowHeight: 28,
        starts,
        top: 0,
        left: 0,
        height: 280,
        width: 250,
        overscan: 2,
      }),
      scrolled: gridWindow({
        rows: 1000,
        rowHeight: 28,
        starts,
        top: 28_000 - 280,
        left: 450,
        height: 280,
        width: 250,
        overscan: 2,
      }),
    }).toStrictEqual({
      starts: 800,
      top: { firstRow: 0, lastRow: 12, firstColumn: 0, lastColumn: 4 },
      scrolled: { firstRow: 988, lastRow: 999, firstColumn: 2, lastColumn: 7 },
    });
  });
});

describe("what a sheet is taken away as", () => {
  it("writes CSV and TSV as RFC 4180 does, and JSON keyed by the head's names", () => {
    const rows: CellValue[][] = [
      ["Item", "Cost", ""],
      ["Desk", 120, 'Oak, "large"'],
      ["Chair", null, "Line\nbreak"],
    ];

    const json: unknown = JSON.parse(jsonOf(rows));

    expect({
      csv: delimitedOf(rows),
      tsv: delimitedOf(rows.slice(0, 2), "\t"),
      json,
    }).toStrictEqual({
      csv: 'Item,Cost,\r\nDesk,120,"Oak, ""large"""\r\nChair,,"Line\nbreak"',
      // A quote is quoted whatever the separator.
      tsv: 'Item\tCost\t\r\nDesk\t120\t"Oak, ""large"""',
      json: [
        { Item: "Desk", Cost: 120, C: 'Oak, "large"' },
        { Item: "Chair", Cost: null, C: "Line\nbreak" },
      ],
    });
  });

  it("round-trips a workbook through Excel: every sheet, its values, a bold head and fitted columns", async () => {
    const excel = await loadExcelJs();
    const book = {
      sheets: [
        {
          name: "Budget",
          rows: [
            ["Item", "Cost"],
            ["Standing desk", 120],
            ["Chair", 45.5],
          ],
          widths: [100, 100],
        },
        {
          name: "Notes",
          rows: [["Paid on Fridays", true]],
          widths: [100, 100],
        },
      ],
    };
    const bytes = await xlsxOf(book, excel);
    const read = await readXlsx(bufferOf(bytes), excel);
    const file = new excel.Workbook();
    await file.xlsx.load(bufferOf(bytes));
    const head = file.getWorksheet("Budget")?.getRow(1).font?.bold;

    expect({
      names: read.sheets.map((sheet) => sheet.name),
      rows: read.sheets.map((sheet) => sheet.rows),
      head,
      fitted:
        (read.sheets[0]?.widths[0] ?? 0) > (read.sheets[0]?.widths[1] ?? 0),
    }).toStrictEqual({
      names: ["Budget", "Notes"],
      rows: [
        [
          ["Item", "Cost"],
          ["Standing desk", 120],
          ["Chair", 45.5],
        ],
        [["Paid on Fridays", true]],
      ],
      head: true,
      fitted: true,
    });
  });

  it("saves edits into the Excel file as it came, keeping its formulas and the cells not edited", async () => {
    const excel = await loadExcelJs();
    const original = new excel.Workbook();
    const sheet = original.addWorksheet("Budget");
    sheet.addRow(["Item", "Cost"]);
    sheet.addRow(["Desk", 120]);
    sheet.addRow(["Total", { formula: "B2", result: 120 }]);
    const bytes = bufferOf(new Uint8Array(await original.xlsx.writeBuffer()));
    const book = await readXlsx(bytes, excel);
    const edits = [{ sheet: 0, row: 1, column: 0, value: "Standing desk" }];
    const saved = await xlsxWithEdits(bytes, book, edits, excel);
    const reread = new excel.Workbook();
    await reread.xlsx.load(bufferOf(saved));
    const written = reread.getWorksheet("Budget");

    expect({
      shown: editedWorkbook(book, edits).sheets[0]?.rows,
      edited: written?.getCell("A2").value,
      kept: written?.getCell("B2").value,
      formula: written?.getCell("B3").formula,
    }).toStrictEqual({
      shown: [
        ["Item", "Cost"],
        ["Standing desk", 120],
        ["Total", 120],
      ],
      edited: "Standing desk",
      kept: 120,
      formula: "B2",
    });
  });
});

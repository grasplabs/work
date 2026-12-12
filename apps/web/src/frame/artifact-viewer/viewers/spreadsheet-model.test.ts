import { describe, expect, it } from "vite-plus/test";

import {
  cellText,
  columnName,
  delimitedOf,
  jsonOf,
  sheetFromText,
} from "./spreadsheet-model.ts";
import type { CellValue } from "./spreadsheet-model.ts";

/** A budget as a CSV file writes it, a quoted field holding a comma and a quote. */
const budget =
  'Item,Cost,Note\r\nDesk,120,"Oak, ""large"""\r\nChair,45,\r\nLamp,9.5,Brass';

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
      lines: [["First line"], ["Second line"]],
    });
  });
});

describe("a sheet's words", () => {
  it("names columns by their letters, past Z too, and shows each value as its words", () => {
    expect({
      letters: [0, 25, 26, 51, 701, 702].map(columnName),
      shown: [null, 3, true, false, "a"].map(cellText),
    }).toStrictEqual({
      letters: ["A", "Z", "AA", "AZ", "ZZ", "AAA"],
      shown: ["", "3", "TRUE", "FALSE", "a"],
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
});

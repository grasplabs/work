import { describe, expect, it } from "vite-plus/test";

import { sheetComing } from "../src/sheet-coming.ts";

// A spreadsheet while the agent writes it: a small table of its newest rows.

const columns = [{ name: "No" }, { name: "Price" }];
const rows = Array.from({ length: 2000 }, (_, at) => [at + 1, `€${at}`]);
const head = String.raw`| No | Price |
| --- | --- |`;

describe(sheetComing, () => {
  it("is the columns' names over the newest rows, however many there are, never one still being written", () => {
    expect(sheetComing([{ columns, rows }], false)).toBe(
      `${head}\n| 1996 | €1995 |\n| 1997 | €1996 |\n| 1998 | €1997 |\n| 1999 | €1998 |`
    );
    expect(sheetComing([{ columns, rows }], true)).toMatch(
      /2000 \| €1999 \|$/u
    );
    expect(sheetComing([{ columns, rows: [[1]] }], false)).toBe(head);
  });

  it("never cuts a character in two", () => {
    const name = `${"a".repeat(23)}😀b`;
    expect(sheetComing([{ columns: [{ name }] }], false)).toBe(
      `| ${"a".repeat(23)} |\n| --- |`
    );
  });

  it("takes whatever came so far", () => {
    for (const tabs of [
      undefined,
      "x",
      [],
      [null],
      [{ name: "A" }],
      [{ columns: [] }],
    ]) {
      expect(sheetComing(tabs, false)).toBe("");
    }
    expect(
      sheetComing(
        [{ columns: [{}, { name: "B" }], rows: [null, [{ formula: 1 }]] }],
        true
      )
    ).toBe("|  | B |\n| --- | --- |\n|  |  |\n|  |  |");
  });
});

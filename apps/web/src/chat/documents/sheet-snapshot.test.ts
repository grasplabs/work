import { describe, expect, it } from "vite-plus/test";

import { snapshotOf } from "./sheet-snapshot.ts";

const long = "A very long explanation of what these signs are for. ".repeat(4);

const cells = () => {
  const book = snapshotOf(
    {
      title: "Budget",
      tabs: [
        {
          name: "Costs",
          total: true,
          columns: [
            { name: "What" },
            { name: "Each", type: "money", currency: "EUR" },
          ],
          rows: [
            ["Desks", 420],
            [long, 80],
            ["=1+1", { formula: "SUM(B2:B3)" }],
          ],
        },
      ],
    },
    "nl"
  );
  return book.sheets[book.sheetOrder[0] ?? ""];
};

describe("a spreadsheet as its grid holds it", () => {
  it("has each formula with what it comes to", () => {
    expect(cells()?.cellData?.[3]?.[1]).toMatchObject({
      f: "=SUM(B2:B3)",
      v: 500,
    });
  });

  it("says of formulas that read each other what the Excel file does, and keeps the others", () => {
    const { sheets } = snapshotOf(
      {
        title: "Loop",
        tabs: [
          {
            name: "Loop",
            columns: [{ name: "A" }, { name: "B" }, { name: "C" }],
            rows: [[{ formula: "B2" }, { formula: "A2" }, { formula: "1+1" }]],
          },
        ],
      },
      "en"
    );
    const row = sheets["tab-0"]?.cellData?.[1];
    expect([0, 1, 2].map((at) => [row?.[at]?.v, row?.[at]?.f])).toStrictEqual([
      ["#REF!", undefined],
      ["#REF!", undefined],
      [2, "=1+1"],
    ]);
  });

  it("keeps a text that looks like a formula a text", () => {
    const cell = cells()?.cellData?.[3]?.[0];
    expect(cell?.v).toBe("=1+1");
    expect(cell?.f).toBeUndefined();
  });

  it("gives a row of wrapped words the height they take", () => {
    const rows = cells()?.rowData;
    expect(rows?.[1]?.h).toBe(24);
    expect(rows?.[2]?.h).toBeGreaterThan(40);
  });
});

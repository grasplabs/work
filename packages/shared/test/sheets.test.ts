import { describe, expect, it } from "vite-plus/test";

import {
  cellAt,
  cellName,
  dateOfDays,
  daysOf,
  formulaLimits,
} from "../src/sheet-formulas.ts";
import {
  calculateSheet,
  sheetTabsSchema,
  SheetTooHeavyError,
} from "../src/sheets.ts";
import type { SheetCell, SheetTab } from "../src/sheets.ts";

// The ways a sheet can fail its person: a total that isn't what Excel makes
// of the same formula; a formula that reaches out of the file; a text that
// becomes one; formulas that read each other for ever, or so many cells
// that they hold up whoever works them out.

const numbers: SheetTab = {
  name: "Costs 2027",
  columns: [
    { name: "What" },
    { name: "Price", type: "money", currency: "EUR" },
    { name: "Count", type: "number" },
    { name: "When", type: "date" },
  ],
  rows: [
    ["Rent", 1200, 3, "2027-01-31"],
    ["Desk", 249.95, 2, "2027-02-15"],
    ["desk lamp", 0.1, 10, "2027-02-16"],
    ["Gift", null, 0, ""],
  ],
};

/** A tab of `times` rows whose formulas each join a long text to itself. */
const repeats = (times: number): SheetTab => ({
  name: "Repeat",
  columns: Array.from({ length: 10 }, (_, at) => ({ name: `C${at}` })),
  rows: Array.from({ length: times }, (_, row) =>
    row === 0
      ? ["x".repeat(2000)]
      : Array.from({ length: 10 }, () => ({ formula: "$A$2&$A$2" }))
  ),
});

/** What `formula` comes to, on a tab of its own beside `numbers`. */
const comesTo = (formula: string) => {
  const { values, problems } = calculateSheet([
    {
      name: "Sum",
      columns: [{ name: "Result" }, { name: "Rate" }],
      rows: [[{ formula }, 0.2]],
    },
    numbers,
  ]);
  return { value: values[0]?.[0]?.[0], problems: problems.length };
};

describe("a sheet's formulas", () => {
  it.each([
    ["1+2*3", 7],
    ["=1+2*3", 7],
    // A minus binds closer than a power, and powers go left to right.
    ["-2^2", 4],
    ["2^3^2", 64],
    ["200*10%", 20],
    ["0.1+0.2=0.3", true],
    ['"a"&1.5&TRUE', "a1.5TRUE"],
    ['"Open"="open"', true],
    ["10/4", 2.5],
    ["$B$2*100", 20],
    ["SUM('Costs 2027'!B2:B5)", 1450.05],
    ["sum('costs 2027'!b2:b5, 1, 2)", 1453.05],
    ["SUMPRODUCT('Costs 2027'!B2:B5,'Costs 2027'!C2:C5)", 4100.9],
    ["AVERAGE('Costs 2027'!C2:C5)", 3.75],
    ["MEDIAN('Costs 2027'!C2:C5)", 2.5],
    ["COUNT('Costs 2027'!A1:D5)", 10],
    ["COUNTA('Costs 2027'!A2:A5)", 4],
    ["COUNTIF('Costs 2027'!A2:A5,\"desk*\")", 2],
    ["COUNTIF('Costs 2027'!A2:A5,\"<>Rent\")", 3],
    ["SUMIF('Costs 2027'!C2:C5,\">=3\",'Costs 2027'!B2:B5)", 1200.1],
    [
      "SUMIFS('Costs 2027'!B2:B5,'Costs 2027'!A2:A5,\"Desk*\",'Costs 2027'!C2:C5,\"<5\")",
      249.95,
    ],
    ["SUMIF('Costs 2027'!D2:D5,\">=2027-02-01\",'Costs 2027'!C2:C5)", 12],
    ["COUNTIF('Costs 2027'!D2:D5,\"2027-02-15\")", 1],
    ['COUNTIF(B2,"=20%")', 1],
    ["COUNTIF('Costs 2027'!A2:A5,TRUE)", 0],
    ["AVERAGEIF('Costs 2027'!C2:C5,\">0\")", 5],
    ["COUNTIFS('Costs 2027'!C2:C5,\">0\",'Costs 2027'!C2:C5,\"<10\")", 2],
    ['IF(1>2,"yes","no")', "no"],
    ['IFERROR(1/0,"none")', "none"],
    ["AND(TRUE,1,2>1)", true],
    ["OR(FALSE,NOT(TRUE))", false],
    ["ROUND(2.675,2)", 2.68],
    ["ROUND(-2.5,0)", -3],
    ["ROUND(1234,-2)", 1200],
    ["ROUNDUP(1.21,1)", 1.3],
    ["ROUNDDOWN(-1.29,1)", -1.2],
    ["MOD(-3,2)", 1],
    ["INT(-1.5)", -2],
    ["SQRT(POWER(3,2)+16)", 5],
    ["VLOOKUP(\"desk\",'Costs 2027'!A2:C5,2,FALSE)", 249.95],
    ["'Costs 2027'!D3-'Costs 2027'!D2", 15],
    // Two minuses make a number of a truth or a text; a plus leaves it be.
    ['SUM(--(1>0),--"10",---1)', 10],
    ['+"a"', "a"],
    ['"10%"+"2027-01-31"-"2027-01-30"', 1.1],
    ["AND('Costs 2027'!A2,TRUE)", true],
    ["OR('Costs 2027'!A2:A5,'Costs 2027'!C5)", false],
    ["ROUND(1.5,400)", 1.5],
    ["MEDIAN(1E308,1E308)", 1e308],
    ["COUNT(1/0,2)", 1],
    ["MAX('Costs 2027'!A2:A5)", 0],
    ["SUMPRODUCT(2,3)", 6],
    ["SUMPRODUCT('Costs 2027'!B2,3)", 3600],
    ["COUNT(TRUE,\"10\",\"ten\",'Costs 2027'!B2,'Costs 2027'!A2)", 3],
    ["MAX('Costs 2027'!B2:B5)-MIN('Costs 2027'!B2:B5)", 1199.9],
  ])("works out %s", (formula, value) => {
    const result = comesTo(formula);
    expect({
      ...result,
      value:
        typeof result.value === "number"
          ? Number(result.value.toFixed(9))
          : result.value,
    }).toStrictEqual({ value, problems: 0 });
  });

  it.each([
    ["1/0", "#DIV/0!"],
    ['--"ten"', "#VALUE!"],
    ["1E308*10", "#NUM!"],
    ["MIN(1E309,5)", "#NUM!"],
    ["SUMPRODUCT('Costs 2027'!B2:B3,3)", "#VALUE!"],
    ["SUM(1E308,1E308)", "#NUM!"],
    ["MOD(1E308,1E-308)", "#NUM!"],
    ['1+"1E999"', "#VALUE!"],
    // As many cells, in another shape.
    ["SUMPRODUCT('Costs 2027'!A2:A3,'Costs 2027'!B2:C2)", "#VALUE!"],
    ["SUMIFS('Costs 2027'!B2:B3,'Costs 2027'!B2:C2,1)", "#VALUE!"],
    [
      "COUNTIFS('Costs 2027'!B2:B3,\">0\",'Costs 2027'!B2:C2,\">0\")",
      "#VALUE!",
    ],
    ['1+"two"', "#VALUE!"],
    ["SUM(", "#NAME?"],
    ["1 2", "#NAME?"],
    ["Total", "#NAME?"],
    ["Missing!A1", "#REF!"],
    ["A1048576", "#REF!"],
    ["SQRT(-1)", "#NUM!"],
    ["VLOOKUP(\"sofa\",'Costs 2027'!A2:C5,2,FALSE)", "#N/A"],
    // Right only in a sorted table, so never worked out quietly wrong.
    ["VLOOKUP(\"desk\",'Costs 2027'!A2:C5,2,TRUE)", "#VALUE!"],
    // What reaches out of the file.
    ['HYPERLINK("https://example.com","Open")', "#NAME?"],
    ['WEBSERVICE("https://example.com")', "#NAME?"],
    ['IMAGE("https://example.com/a.png")', "#NAME?"],
    ['INDIRECT("A1")', "#NAME?"],
    ["cmd|' /C calc'!A0", "#NAME?"],
    ["[other.xlsx]Sheet1!A1", "#NAME?"],
    ["constructor(1)", "#NAME?"],
    [`${"(".repeat(60)}1${")".repeat(60)}`, "#NAME?"],
    [`"${"a".repeat(256)}"`, "#VALUE!"],
    [`1${"+1".repeat(formulaLimits.length)}`, "#NAME?"],
  ])("says what is off about %s", (formula, error) => {
    expect(comesTo(formula)).toStrictEqual({ value: { error }, problems: 1 });
  });

  it.each([
    "VLOOKUP(\"desk\",'Costs 2027'!A2:C5,2,TRUE)",
    "IFERROR(VLOOKUP(\"desk\",'Costs 2027'!A2:C5,2,1),0)",
    "SUMIF('Costs 2027'!C2:C5,\">1\",'Costs 2027'!B2:B3)",
    "SUM('Costs 2027'!B2:B5*2)",
    "IFERROR(SUMPRODUCT('Costs 2027'!B2:B3*2,'Costs 2027'!C2:C3),0)",
    "IFERROR(SUMIFS('Costs 2027'!B2:B4*2,'Costs 2027'!C2:C4,\">0\"),0)",
    "IFERROR(COUNTIFS('Costs 2027'!B2:B4,1/0,'Costs 2027'!C2:C4*2,1),0)",
    "IFERROR(SUMIF('Costs 2027'!C2:C4,\">0\",5),0)",
    "COUNTIF('Costs 2027'!A2:A5,\"~*\")",
  ])(
    "keeps no formula of %s, which Excel would work out otherwise",
    (formula) => {
      const { formulas, problems, values } = calculateSheet([
        {
          name: "Sum",
          columns: [{ name: "Result" }, { name: "Valid" }],
          rows: [[{ formula }, { formula: "1/0" }]],
        },
        numbers,
      ]);
      expect(values[0]?.[0]?.[0]).toStrictEqual({ error: "#VALUE!" });
      expect([...(formulas[0]?.keys() ?? [])]).toStrictEqual(["B2"]);
      expect(problems[0]?.problem).toContain("can't be used");
    }
  );

  it("lets no sum past the largest number into another formula", () => {
    const large = [[1e308], [1e308]];
    const { values } = calculateSheet([
      {
        name: "Large",
        columns: [{ name: "N", type: "number" }],
        rows: [
          ...large,
          [{ formula: 'SUMIF(A2:A3,">0")' }],
          [{ formula: "A4*0" }],
          [{ formula: "IFERROR(A4,1)" }],
        ],
      },
    ]);
    expect(values[0]?.slice(2)).toStrictEqual([
      [{ error: "#NUM!" }],
      [{ error: "#NUM!" }],
      [1],
    ]);
  });

  it("reads millions of cells without holding them", () => {
    const ranges = Array.from({ length: 70 }, () => "Held!A2:Z2001").join(",");
    const rows: SheetCell[][] = Array.from({ length: 2000 }, () => [1]);
    const of = (name: string) =>
      calculateSheet([
        { name: "Held", columns: [{ name: "N" }], rows },
        {
          name: "Sum",
          columns: [{ name: "N" }],
          rows: [[{ formula: `${name}(${ranges})` }]],
        },
      ]).values[1]?.[0]?.[0];
    expect(["SUM", "COUNTA", "MAX"].map(of)).toStrictEqual([
      140_000, 140_000, 1,
    ]);
    // The one that needs its numbers side by side.
    expect(() => of("MEDIAN")).toThrow(SheetTooHeavyError);
  });

  it("keeps a text a text, and says where one looks like a formula", () => {
    const { values, formulas, problems } = calculateSheet([
      { name: "Names", columns: [{ name: "Who" }], rows: [["=1+1"], ["-Ann"]] },
    ]);
    expect(values).toStrictEqual([[["=1+1"], ["-Ann"]]]);
    expect(formulas[0]?.size).toBe(0);
    expect(problems.map(({ cell }) => cell)).toStrictEqual(["A2"]);
  });

  it("works out formulas in whatever order they stand, and names those that read themselves", () => {
    const rows: SheetCell[][] = Array.from({ length: 1500 }, (_, index) => [
      // Each the one under it plus one, the last a plain number.
      index === 1499 ? 1 : { formula: `A${index + 3}+1` },
    ]);
    expect(
      calculateSheet([{ name: "Down", columns: [{ name: "N" }], rows }])
        .values[0]?.[0]
    ).toStrictEqual([1500]);

    const { problems, values } = calculateSheet([
      {
        name: "Round",
        columns: [{ name: "N" }],
        rows: [
          [{ formula: "A3" }],
          [{ formula: "A2+1" }],
          [{ formula: "SUM(A2:A4)" }],
          [{ formula: "1+1" }],
        ],
      },
    ]);
    expect(problems.map(({ cell }) => cell).toSorted()).toStrictEqual([
      "A2",
      "A3",
      "A4",
    ]);
    expect(values[0]?.[3]).toStrictEqual([2]);
  });

  it("counts a truth and a number written as text as Excel does", () => {
    const { values } = calculateSheet([
      {
        name: "Mixed",
        columns: [{ name: "Held" }, { name: "Counted" }],
        rows: [
          [true, { formula: "COUNTIF(A2:A5,TRUE)" }],
          [false, { formula: "COUNTIF(A2:A5,5)" }],
          ["5", { formula: 'COUNTIF(A2:A5,">4")' }],
          [5, { formula: 'COUNTIF(A2:A5,"<>5")' }],
        ],
      },
    ]);
    expect(values[0]?.map(([, counted]) => counted)).toStrictEqual([
      1, 2, 1, 2,
    ]);
  });

  it("writes a tab's name in quotes, as Excel reads Q1 as a cell", () => {
    const columns = [{ name: "N", type: "number" as const }];
    const { values, formulas, problems } = calculateSheet([
      { name: "Q1", columns, rows: [[2]] },
      { name: "It's", columns, rows: [[3]] },
      {
        name: "Year",
        columns,
        rows: [[{ formula: "q1!a2+'It''s'!A2" }]],
      },
    ]);
    expect({
      value: values[2]?.[0]?.[0],
      written: formulas[2]?.get("A2"),
      problems,
    }).toStrictEqual({ value: 5, written: "'q1'!A2+'It''s'!A2", problems: [] });
  });

  it("works through more waiting formulas than one call takes parts", () => {
    const cells = Array.from({ length: 1990 }, () =>
      Array.from({ length: 9 }, () => ({ formula: "1" }))
    );
    const all = Array.from({ length: 8 }, () => "A3:I1992").join(",");
    const { values } = calculateSheet([
      {
        name: "Wide",
        columns: Array.from({ length: 9 }, (_, at) => ({ name: `C${at}` })),
        rows: [[{ formula: `SUM(${all})` }], ...cells],
      },
    ]);
    expect(values[0]?.[0]?.[0]).toBe(1990 * 9 * 8);
  });

  it("works out a dense sheet, each cell reading all under it", () => {
    const [rows, columns] = [30, 20];
    const last = "T";
    const { values, problems } = calculateSheet([
      {
        name: "Dense",
        columns: Array.from({ length: columns }, (_, at) => ({
          name: `C${at}`,
        })),
        // Each the largest of all the rows under it, plus one.
        rows: Array.from({ length: rows }, (_, row) =>
          Array.from({ length: columns }, () =>
            row === rows - 1
              ? 1
              : { formula: `MAX(A${row + 3}:${last}${rows + 1})+1` }
          )
        ),
      },
    ]);
    expect(problems).toStrictEqual([]);
    expect(values[0]?.map(([first]) => first)).toStrictEqual(
      Array.from({ length: rows }, (_, row) => rows - row)
    );
  });

  it("stops at more cells than one sheet may read", () => {
    const tab: SheetTab = {
      name: "Heavy",
      columns: [{ name: "N", type: "number" }, { name: "Sum" }],
      rows: Array.from({ length: 2000 }, () => [
        1,
        { formula: "SUM(A1:A5000)+SUM(A1:A5000)" },
      ]),
    };
    expect(() => calculateSheet([tab])).toThrow(SheetTooHeavyError);
  });

  it("holds a text that doubles with every row to what a cell holds", () => {
    const tab: SheetTab = {
      name: "Double",
      columns: [{ name: "T" }],
      rows: Array.from({ length: 60 }, (_, row) => [
        row === 0 ? "ab" : { formula: `A${row + 1}&A${row + 1}` },
      ]),
    };
    const { values } = calculateSheet([tab]);
    expect(values[0]?.[13]?.[0]).toHaveLength(2 ** 14);
    expect(values[0]?.[14]?.[0]).toStrictEqual({ error: "#VALUE!" });
  });

  it("stops at a small sheet whose formulas repeat a long text", () => {
    expect(calculateSheet([repeats(40)]).problems).toStrictEqual([]);
    expect(() => calculateSheet([repeats(200)])).toThrow("too much text");
  });

  it("stops at conditions that take too long to compare", () => {
    const tab: SheetTab = {
      name: "Slow",
      columns: [{ name: "T" }, { name: "N" }],
      rows: Array.from({ length: 1000 }, () => [
        "a".repeat(2000),
        { formula: `COUNTIF(A2:A1001,"*${"a".repeat(200)}b")` },
      ]),
    };
    expect(() => calculateSheet([tab])).toThrow(SheetTooHeavyError);
  });

  it("takes no sheet whose texts together are more than one row of storage holds", () => {
    const tab = {
      name: "Long",
      columns: [{ name: "T" }],
      rows: Array.from({ length: 201 }, () => ["a".repeat(2000)]),
    };
    expect(sheetTabsSchema.safeParse([tab]).success).toBeFalsy();
  });

  it("reads the columns' names as row 1", () => {
    expect(comesTo("'Costs 2027'!B1").value).toBe("Price");
  });

  it("names cells and days as Excel does", () => {
    expect(
      [0, 25, 26, 701, 702].map((column) => cellName({ row: 0, column }))
    ).toStrictEqual(["A1", "Z1", "AA1", "ZZ1", "AAA1"]);
    expect([cellAt("$AB$12"), cellAt("A0")]).toStrictEqual([
      { row: 11, column: 27 },
      undefined,
    ]);
    expect(daysOf("2027-01-01")).toBe(46_388);
    expect(dateOfDays(46_388)?.toISOString().slice(0, 10)).toBe("2027-01-01");
    expect(["2027-02-30", "1 January", "1899-12-31"].map(daysOf)).toStrictEqual(
      [undefined, undefined, undefined]
    );
  });
});

describe("a sheet's tabs", () => {
  const tab = { name: "One", columns: [{ name: "A" }], rows: [["x"]] };

  it.each([
    ["a name Excel refuses", [{ ...tab, name: "a/b" }]],
    ["a name with a character no file holds", [{ ...tab, name: "a\u0001" }]],
    ["a name with half a character", [{ ...tab, name: "a\uD800" }]],
    ["the name Excel keeps", [{ ...tab, name: "History" }]],
    ["two tabs of one name", [tab, { ...tab, name: "ONE" }]],
    ["a row wider than its columns", [{ ...tab, rows: [["x", "y"]] }]],
    ["no tab", []],
    ["a number that is none", [{ ...tab, rows: [[Number.NaN]] }]],
    [
      "too many cells",
      Array.from({ length: 11 }, (_, index) => ({
        name: `T${index}`,
        columns: [{ name: "A" }],
        rows: Array.from({ length: 2000 }, () => ["x"]),
      })),
    ],
  ])("refuses %s", (_, tabs) => {
    expect(sheetTabsSchema.safeParse(tabs).success).toBeFalsy();
  });
});

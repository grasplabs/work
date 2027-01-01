import { z } from "zod";

import { FormulaError } from "./sheet-errors.ts";
import type { SheetErrorCode } from "./sheet-errors.ts";
import {
  cellName,
  daysOf,
  formulaLimits,
  isSheetError,
  readFormula,
  readsOf,
} from "./sheet-formulas.ts";
import type { CellPlace, Formula, SheetValue } from "./sheet-formulas.ts";
import { workedOut } from "./sheet-values.ts";

// A spreadsheet an agent writes in a chat (chat-task.ts): its tabs, each a
// table with named columns, and its cells. A text is always text, also one
// that begins with `=`: what a customer wrote, copied into a sheet, never
// becomes a formula. Only a cell written as one is.

/** The bounds of a spreadsheet the agent writes in a chat (`writeSheet`). */
export const sheetLimits = {
  tabs: 12,
  /** The most Excel takes in a tab's name. */
  tabNameLength: 31,
  columns: 60,
  columnNameLength: 120,
  rows: 2000,
  /** Of all its tabs together. */
  cells: 20_000,
  textLength: 2000,
  /** Of the texts and formulas of all its tabs: a change keeps the whole sheet in one row of its chat's storage. */
  characters: 400_000,
  /** Of the texts its formulas come to: a file holds each of them whole. */
  formulaCharacters: 2_000_000,
} as const;

/** What a column holds, which decides how its cells are shown. */
export const sheetColumnTypes = [
  "text",
  "number",
  "money",
  "percent",
  "date",
] as const;

export type SheetColumnType = (typeof sheetColumnTypes)[number];

/** A cell as written: a text, a number, yes or no, nothing, or a formula. */
export const sheetCellSchema = z.union([
  z.string().max(sheetLimits.textLength),
  z.number(),
  z.boolean(),
  z.null(),
  z.strictObject({
    formula: z.string().trim().min(1).max(formulaLimits.length),
  }),
]);

export type SheetCell = z.infer<typeof sheetCellSchema>;

const columnSchema = z.strictObject({
  name: z.string().trim().min(1).max(sheetLimits.columnNameLength),
  type: z.enum(sheetColumnTypes).optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/u)
    .optional()
    .describe("For money, as in EUR"),
});

export type SheetColumn = z.infer<typeof columnSchema>;

/**
 * What Excel takes in no tab's name, the one it keeps for itself among
 * them, and what a file can't hold or would write otherwise: two names
 * could then be one.
 */
const notInTabName =
  /[*/:?[\\\]]|^'|'$|\p{Control}|\p{Surrogate}|[\uFFFE\uFFFF]|^history$/iu;

const tabSchema = z
  .strictObject({
    name: z
      .string()
      .trim()
      .min(1)
      .max(sheetLimits.tabNameLength)
      .refine((name) => !notInTabName.test(name), {
        error:
          "A tab's name can't hold * / : ? [ \\ ] or a character nobody sees, start or end with ', or be History",
      }),
    columns: z.array(columnSchema).min(1).max(sheetLimits.columns),
    rows: z.array(z.array(sheetCellSchema)).max(sheetLimits.rows),
    total: z.boolean().optional().describe("Whether its last row is a total"),
  })
  .refine(
    ({ columns, rows }) => rows.every(({ length }) => length <= columns.length),
    {
      error: "A row has more cells than there are columns",
    }
  );

export type SheetTab = z.infer<typeof tabSchema>;

/** How many cells `tabs` have in all, the empty ones too. */
const cellsIn = (tabs: readonly SheetTab[]): number => {
  let cells = 0;
  for (const { rows, columns } of tabs) {
    cells += rows.length * columns.length;
  }
  return cells;
};

/** How many characters `tabs` hold in all. */
const charactersIn = (tabs: readonly SheetTab[]): number => {
  let characters = 0;
  for (const cell of tabs.flatMap(({ rows }) => rows.flat())) {
    if (typeof cell === "string") {
      characters += cell.length;
    } else if (typeof cell === "object" && cell !== null) {
      characters += cell.formula.length;
    }
  }
  return characters;
};

/** The tabs of a spreadsheet, as the agent writes them. */
export const sheetTabsSchema = z
  .array(tabSchema)
  .min(1)
  .max(sheetLimits.tabs)
  .refine(
    (tabs) =>
      new Set(tabs.map(({ name }) => name.toLowerCase())).size === tabs.length,
    { error: "Two tabs have the same name" }
  )
  .refine((tabs) => cellsIn(tabs) <= sheetLimits.cells, {
    error: `More than ${sheetLimits.cells} cells in all`,
  })
  .refine((tabs) => charactersIn(tabs) <= sheetLimits.characters, {
    error: `More than ${sheetLimits.characters} characters in all`,
  });

/** What is off about a cell, for the agent to mend: a formula it can't use, or one that comes to nothing. */
export interface SheetProblem {
  tab: string;
  cell: string;
  problem: string;
}

/** A formula's place and text, and what it comes to. */
export interface SheetResult {
  /** What each cell holds, by tab, row (the columns' names not counted) and column. */
  values: SheetValue[][][];
  /** Each formula as the file writes it, by tab and cell name; one that can't be read is not among them. */
  formulas: ReadonlyMap<string, string>[];
  problems: SheetProblem[];
}

const tooHeavy = {
  reads:
    "Its formulas read too many cells together: use fewer of them, or smaller ranges.",
  text: "Its formulas come to too much text together: use fewer of them that repeat or join long texts.",
} as const;

/** Thrown where a sheet's formulas read more cells, or come to more text, than one sheet's may. */
export class SheetTooHeavyError extends Error {
  constructor(what: keyof typeof tooHeavy) {
    super(tooHeavy[what]);
    this.name = "SheetTooHeavyError";
  }
}

const typeOf = ({ columns }: SheetTab, column: number): SheetColumnType =>
  columns[column]?.type ?? "text";

interface FormulaCell extends Formula {
  at: CellPlace;
  state: "done" | "new" | "open";
  value: SheetValue;
}

/** What a cell without a formula holds. */
const heldIn = (cell: SheetCell | undefined, type: SheetColumnType) => {
  if (cell === undefined || cell === "") {
    return null;
  }
  if (typeof cell === "string" && type === "date") {
    return daysOf(cell) ?? cell;
  }
  return typeof cell === "object" ? null : cell;
};

/** What is off about a written cell that is no formula, if anything. */
const offAbout = (
  cell: SheetCell | undefined,
  type: SheetColumnType
): string | undefined => {
  if (typeof cell !== "string" || cell === "") {
    return undefined;
  }
  if (type === "date") {
    return daysOf(cell) === undefined
      ? "is no date as 2027-03-31, so it stays text"
      : undefined;
  }
  if (type !== "text") {
    return "is text in a column of numbers";
  }
  return cell.startsWith("=")
    ? 'is text that begins with "=": a formula is written as { "formula": "..." }'
    : undefined;
};

/** What a formula that came to `code` is told of. */
const cameTo: Record<SheetErrorCode, string> = {
  "#CIRCULAR!": "reads itself",
  "#DIV/0!": "divides by nothing",
  "#N/A": "finds nothing",
  "#NAME?": "can't be read",
  "#NUM!": "comes to no number",
  "#REF!": "reads a cell that isn't there",
  "#VALUE!": "works with a value of the wrong kind",
};

/**
 * Works out every formula of `tabs`, each once, whatever order they stand
 * in. Row 1 of a tab is its columns' names, so its first row of cells is
 * row 2. Throws {@link SheetTooHeavyError} past what one sheet may read, or come to.
 */
export const calculateSheet = (tabs: readonly SheetTab[]): SheetResult => {
  const names = tabs.map(({ name }) => name);
  const problems: SheetProblem[] = [];
  const formulas = tabs.map(() => new Map<string, string>());
  /** The formulas, by tab, row and column. */
  const cells = tabs.map(({ rows }) =>
    rows.map((): (FormulaCell | undefined)[] => [])
  );
  const all: FormulaCell[] = [];
  const tell = (at: CellPlace, problem: string) => {
    problems.push({
      tab: names[at.tab] ?? "",
      cell: cellName(at),
      problem,
    });
  };
  const values = tabs.map((tab, index) =>
    tab.rows.map((row, rowAt) =>
      tab.columns.map((_, column): SheetValue => {
        const cell = row[column];
        const type = typeOf(tab, column);
        // Under the row of the columns' names.
        const at = { tab: index, row: rowAt + 1, column };
        if (typeof cell !== "object" || cell === null) {
          const off = offAbout(cell, type);
          if (off !== undefined) {
            tell(at, off);
          }
          return heldIn(cell, type);
        }
        try {
          const formula = readFormula(cell.formula, names, index);
          const placed: FormulaCell = {
            ...formula,
            at,
            state: "new",
            value: null,
          };
          all.push(placed);
          const inRow = cells[index]?.[rowAt];
          if (inRow !== undefined) {
            inRow[column] = placed;
          }
          formulas[index]?.set(cellName(at), formula.text);
          return null;
        } catch (error) {
          if (!(error instanceof FormulaError)) {
            throw error;
          }
          tell(at, `can't be used: ${error.message}`);
          return { error: error.code };
        }
      })
    )
  );

  let reads = 0;
  const count = (more: number) => {
    reads += more;
    if (reads > formulaLimits.reads) {
      throw new SheetTooHeavyError("reads");
    }
  };
  const read = ({ tab, row, column }: CellPlace): SheetValue => {
    const value =
      row === 0
        ? (tabs[tab]?.columns[column]?.name ?? null)
        : (values[tab]?.[row - 1]?.[column] ?? null);
    // A long text takes longer to compare and to join.
    count(1 + (typeof value === "string" ? Math.floor(value.length / 64) : 0));
    return value;
  };
  /**
   * The formulas `cell` reads that aren't worked out yet, found one by one
   * as they are asked for, so none is kept while another is worked out.
   *
   * @yields {FormulaCell} the next of them
   */
  const waitsFor = function* waitsFor(
    cell: FormulaCell
  ): Generator<FormulaCell, undefined> {
    for (const { from, to } of readsOf(cell.node)) {
      count((to.row - from.row + 1) * (to.column - from.column + 1));
      const rows = cells[from.tab] ?? [];
      const last = Math.min(rows.length, to.row);
      for (let row = Math.max(1, from.row); row <= last; row += 1) {
        const inRow = rows[row - 1] ?? [];
        const end = Math.min(inRow.length - 1, to.column);
        for (let { column } = from; column <= end; column += 1) {
          const each = inRow[column];
          if (each !== undefined && each.state !== "done") {
            yield each;
          }
        }
      }
    }
    return undefined;
  };
  let characters = 0;
  const settle = (cell: FormulaCell, came: SheetValue) => {
    if (typeof came === "string") {
      characters += came.length;
      if (characters > sheetLimits.formulaCharacters) {
        throw new SheetTooHeavyError("text");
      }
    }
    // Nothing that is no number goes on into another formula or a file.
    const value: SheetValue =
      typeof came === "number" && !Number.isFinite(came)
        ? { error: "#NUM!" }
        : came;
    cell.state = "done";
    cell.value = value;
    const { tab, row, column } = cell.at;
    const inRow = values[tab]?.[row - 1];
    if (inRow !== undefined) {
      inRow[column] = value;
    }
    if (isSheetError(value) && formulas[tab]?.has(cellName(cell.at)) === true) {
      tell(cell.at, `comes to ${value.error}: it ${cameTo[value.error]}`);
    }
  };

  /** What `cell` comes to; one that Excel would work out and this doesn't is no formula of the file. */
  const outcome = (cell: FormulaCell): SheetValue => {
    try {
      return workedOut(cell.node, read, count);
    } catch (error) {
      if (!(error instanceof FormulaError)) {
        throw error;
      }
      formulas[cell.at.tab]?.delete(cellName(cell.at));
      tell(cell.at, `can't be used: ${error.message}`);
      return { error: error.code };
    }
  };

  // Depth first with a list of its own, never the stack: a column may add
  // up the row above it two thousand times over. A formula stands in it once.
  const open: {
    cell: FormulaCell;
    waits: Generator<FormulaCell, undefined>;
  }[] = [];
  const start = (cell: FormulaCell) => {
    cell.state = "open";
    open.push({ cell, waits: waitsFor(cell) });
  };
  for (const first of all) {
    if (first.state === "new") {
      start(first);
    }
    for (let last = open.at(-1); last !== undefined; last = open.at(-1)) {
      const { value: next } = last.waits.next();
      if (next?.state === "new") {
        start(next);
      } else {
        open.pop();
        settle(
          last.cell,
          next === undefined ? outcome(last.cell) : { error: "#CIRCULAR!" }
        );
      }
    }
  }
  return { values, formulas, problems };
};

// The formulas a spreadsheet an agent writes may hold (sheets.ts): read by
// their grammar (ECMA-376 part 1, 18.17), worked out here, and written into
// the file. Both core, which tells the agent what they come to before its
// person has the file, and the page, which shows them and saves the file
// with their results in it, work them out by this. Only functions that
// compute from the sheet's own cells are known: none reaches another file,
// an address or a program, whatever a sheet's writer read.

import { FormulaError } from "./sheet-errors.ts";
import type { SheetErrorCode } from "./sheet-errors.ts";

export interface SheetError {
  error: SheetErrorCode;
}

/** What a cell holds once worked out: a date is its number of days, as Excel counts them. */
export type SheetValue = SheetError | boolean | number | string | null;

export const isSheetError = (value: SheetValue): value is SheetError =>
  typeof value === "object" && value !== null;

/** A cell's place: its tab, row and column, each counted from 0. */
export interface CellPlace {
  tab: number;
  row: number;
  column: number;
}

export type FormulaOperator =
  | "&"
  | "*"
  | "+"
  | "-"
  | "/"
  | "<"
  | "<="
  | "<>"
  | "="
  | ">"
  | ">="
  | "^";

export interface RangeNode {
  kind: "range";
  from: CellPlace;
  to: CellPlace;
}

export type FormulaNode =
  | { kind: "value"; value: SheetValue }
  | { kind: "cell"; at: CellPlace }
  | RangeNode
  | { kind: "minus"; of: FormulaNode }
  | { kind: "percent"; of: FormulaNode }
  | {
      kind: "operator";
      operator: FormulaOperator;
      left: FormulaNode;
      right: FormulaNode;
    }
  | { kind: "call"; name: string; parts: FormulaNode[] };

/** A formula as read: what to work out, and how the file writes it. */
export interface Formula {
  node: FormulaNode;
  text: string;
}

/** The bounds of one formula, and of the cells all of a sheet's read together. */
export const formulaLimits = {
  length: 1000,
  depth: 40,
  /** The longest text in one, in Excel. */
  text: 255,
  reads: 10_000_000,
  /** The last row and column one may name: past what a sheet here holds. */
  row: 5000,
  column: 100,
} as const;

const lettersIn = 26;

/** The letters of column `column`, counted from 0: "A", "AB". */
export const columnLetters = (column: number): string => {
  let letters = "";
  for (let left = column + 1; left > 0; left = Math.floor((left - 1) / 26)) {
    letters = String.fromCodePoint(65 + ((left - 1) % lettersIn)) + letters;
  }
  return letters;
};

/** A cell's name in its tab: "B7". */
export const cellName = ({ row, column }: Omit<CellPlace, "tab">): string =>
  `${columnLetters(column)}${row + 1}`;

const cellPattern = /^\$?(?<letters>[A-Z]{1,3})\$?(?<row>[1-9]\d{0,6})$/iu;

/** The place `name` ("B7", "$B$7") names in a tab; `undefined` where it is no cell's name. */
export const cellAt = (name: string): Omit<CellPlace, "tab"> | undefined => {
  const { letters, row } = cellPattern.exec(name)?.groups ?? {};
  if (letters === undefined || row === undefined) {
    return undefined;
  }
  let column = 0;
  for (const letter of letters.toUpperCase()) {
    column = column * lettersIn + ((letter.codePointAt(0) ?? 65) - 64);
  }
  return { row: Number(row) - 1, column: column - 1 };
};

const dayMs = 86_400_000;
/** The day Excel's count of days starts from. */
const dayNone = Date.UTC(1899, 11, 30);
/** The first day Excel's count and the calendar agree on: 1 March 1900. */
const firstDay = 61;

const datePattern = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/u;

/** A date ("2027-03-31") as Excel's number of days; `undefined` for any other text. */
export const daysOf = (text: string): number | undefined => {
  const { year, month, day } = datePattern.exec(text)?.groups ?? {};
  const ms = Date.UTC(Number(year), Number(month) - 1, Number(day));
  if (
    Number.isNaN(ms) ||
    new Date(ms).toISOString().slice(0, 10) !== text ||
    (ms - dayNone) / dayMs < firstDay
  ) {
    return undefined;
  }
  return (ms - dayNone) / dayMs;
};

/** The date Excel's number of days `days` is, in UTC; `undefined` for a number that is none. */
export const dateOfDays = (days: number): Date | undefined =>
  days < firstDay || days >= 2_958_466
    ? undefined
    : new Date(dayNone + Math.floor(days) * dayMs);

/** How many parts each function takes, at least and at most. */
const functions: Record<string, readonly [number, number]> = {
  ABS: [1, 1],
  AND: [1, 255],
  AVERAGE: [1, 255],
  AVERAGEIF: [2, 3],
  COUNT: [1, 255],
  COUNTA: [1, 255],
  COUNTIF: [2, 2],
  COUNTIFS: [2, 254],
  IF: [2, 3],
  IFERROR: [2, 2],
  INT: [1, 1],
  MAX: [1, 255],
  MEDIAN: [1, 255],
  MIN: [1, 255],
  MOD: [2, 2],
  NOT: [1, 1],
  OR: [1, 255],
  POWER: [2, 2],
  ROUND: [2, 2],
  ROUNDDOWN: [2, 2],
  ROUNDUP: [2, 2],
  SQRT: [1, 1],
  SUM: [1, 255],
  SUMIF: [2, 3],
  SUMIFS: [3, 255],
  SUMPRODUCT: [1, 255],
  VLOOKUP: [4, 4],
};

/** The functions a formula may call, by name. */
export const formulaFunctions: readonly string[] = Object.keys(functions);

const tokenPattern =
  /(?<space>[ \t\r\n]+)|(?<text>"(?:[^"]|"")*")|(?<cell>(?:(?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?\$?[A-Za-z]{1,3}\$?[1-9]\d{0,6}(?![\p{L}\p{N}_.(!]))|(?<number>(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?)|(?<name>[A-Za-z][A-Za-z\d.]*)|(?<sign><=|>=|<>|[-+*/^&=<>%(),:])/uy;

interface Token {
  kind: "cell" | "name" | "number" | "sign" | "text";
  text: string;
}

const tokensOf = (formula: string): Token[] => {
  const tokens: Token[] = [];
  let at = 0;
  while (at < formula.length) {
    tokenPattern.lastIndex = at;
    const groups = tokenPattern.exec(formula)?.groups;
    if (groups === undefined) {
      throw new FormulaError(
        "#NAME?",
        `it can't be read from "${formula.slice(at, at + 20)}"`
      );
    }
    at = tokenPattern.lastIndex;
    for (const kind of ["cell", "name", "number", "sign", "text"] as const) {
      const text = groups[kind];
      if (text !== undefined) {
        tokens.push({ kind, text });
      }
    }
  }
  return tokens;
};

/** Which operators bind at each level, loosest first. */
const levels: readonly (readonly FormulaOperator[])[] = [
  ["<", "<=", "<>", "=", ">", ">="],
  ["&"],
  ["+", "-"],
  ["*", "/"],
  ["^"],
];

class Reader {
  readonly #tokens: readonly Token[];
  readonly #tabs: readonly string[];
  readonly #tab: number;
  #at = 0;
  #depth = 0;

  constructor(tokens: readonly Token[], tabs: readonly string[], tab: number) {
    this.#tokens = tokens;
    this.#tabs = tabs;
    this.#tab = tab;
  }

  whole(): FormulaNode {
    const node = this.#level(0);
    const left = this.#tokens[this.#at];
    if (left !== undefined) {
      throw new FormulaError("#NAME?", `"${left.text}" is out of place`);
    }
    return node;
  }

  #sign(...signs: string[]): string | undefined {
    const token = this.#tokens[this.#at];
    if (token?.kind !== "sign" || !signs.includes(token.text)) {
      return undefined;
    }
    this.#at += 1;
    return token.text;
  }

  #level(level: number): FormulaNode {
    const signs = levels[level];
    if (signs === undefined) {
      return this.#signed();
    }
    const taken = () => signs.find((each) => this.#sign(each) !== undefined);
    let left = this.#level(level + 1);
    for (let operator = taken(); operator !== undefined; operator = taken()) {
      left = {
        kind: "operator",
        operator,
        left,
        right: this.#level(level + 1),
      };
    }
    return left;
  }

  /** A minus binds closer than a power, as Excel has it: -2^2 is 4. */
  #signed(): FormulaNode {
    const signs: string[] = [];
    for (
      let sign = this.#sign("-", "+");
      sign !== undefined;
      sign = this.#sign("-", "+")
    ) {
      signs.push(sign);
    }
    let node = this.#part();
    while (this.#sign("%") !== undefined) {
      node = { kind: "percent", of: node };
    }
    const minuses = signs.filter((sign) => sign === "-").length;
    if (minuses === 0) {
      return node;
    }
    // Two cancel each other out, and still make a number of what isn't one.
    return minuses % 2 === 1
      ? { kind: "minus", of: node }
      : { kind: "minus", of: { kind: "minus", of: node } };
  }

  #inside(): FormulaNode {
    this.#depth += 1;
    if (this.#depth > formulaLimits.depth) {
      throw new FormulaError("#NAME?", "it is nested too deep");
    }
    const node = this.#level(0);
    this.#depth -= 1;
    return node;
  }

  #part(): FormulaNode {
    const token = this.#tokens[this.#at];
    this.#at += 1;
    if (token?.kind === "number") {
      const value = Number(token.text);
      if (!Number.isFinite(value)) {
        throw new FormulaError("#NUM!", `${token.text} is too large a number`);
      }
      return { kind: "value", value };
    }
    if (token?.kind === "text") {
      const value = token.text.slice(1, -1).replaceAll('""', '"');
      if (value.length > formulaLimits.text) {
        throw new FormulaError(
          "#VALUE!",
          `a text in it is longer than ${formulaLimits.text} characters: put it in a cell of its own`
        );
      }
      return { kind: "value", value };
    }
    if (token?.kind === "cell") {
      return this.#cells(token.text);
    }
    if (token?.kind === "name") {
      return this.#named(token.text.toUpperCase());
    }
    if (token?.text === "(") {
      const node = this.#inside();
      this.#close();
      return node;
    }
    throw new FormulaError(
      "#NAME?",
      token === undefined
        ? "it ends too early"
        : `"${token.text}" is out of place`
    );
  }

  #close(): void {
    if (this.#sign(")") === undefined) {
      throw new FormulaError("#NAME?", "a bracket isn't closed");
    }
  }

  #cells(text: string): FormulaNode {
    const from = this.#place(text);
    if (this.#sign(":") === undefined) {
      return { kind: "cell", at: from };
    }
    const token = this.#tokens[this.#at];
    this.#at += 1;
    if (token?.kind !== "cell" || token.text.includes("!")) {
      throw new FormulaError("#REF!", "a range needs its last cell");
    }
    const to = this.#place(token.text);
    return {
      kind: "range",
      from: {
        tab: from.tab,
        row: Math.min(from.row, to.row),
        column: Math.min(from.column, to.column),
      },
      to: {
        tab: from.tab,
        row: Math.max(from.row, to.row),
        column: Math.max(from.column, to.column),
      },
    };
  }

  #place(text: string): CellPlace {
    const end = text.lastIndexOf("!");
    const cell = cellAt(text.slice(end + 1));
    const written = text.slice(0, Math.max(end, 0));
    const name = written.startsWith("'")
      ? written.slice(1, -1).replaceAll("''", "'")
      : written;
    const tab =
      name === ""
        ? this.#tab
        : this.#tabs.findIndex(
            (each) => each.toLowerCase() === name.toLowerCase()
          );
    if (tab === -1) {
      throw new FormulaError("#REF!", `there is no tab "${name}"`);
    }
    if (
      cell === undefined ||
      cell.row >= formulaLimits.row ||
      cell.column >= formulaLimits.column
    ) {
      throw new FormulaError(
        "#REF!",
        `${text} is past what a sheet here holds: name the range's own last row`
      );
    }
    return { tab, ...cell };
  }

  #named(name: string): FormulaNode {
    if (this.#sign("(") === undefined) {
      if (name === "TRUE" || name === "FALSE") {
        return { kind: "value", value: name === "TRUE" };
      }
      throw new FormulaError("#NAME?", `"${name}" means nothing here`);
    }
    const takes = Object.hasOwn(functions, name) ? functions[name] : undefined;
    if (takes === undefined) {
      throw new FormulaError(
        "#NAME?",
        `${name} isn't one of the functions it may use (${formulaFunctions.join(", ")})`
      );
    }
    const parts: FormulaNode[] = [];
    if (this.#sign(")") === undefined) {
      do {
        parts.push(this.#inside());
      } while (this.#sign(",") !== undefined);
      this.#close();
    }
    const [least, most] = takes;
    if (parts.length < least || parts.length > most) {
      throw new FormulaError(
        "#VALUE!",
        `${name} has too few or too many parts`
      );
    }
    return { kind: "call", name, parts };
  }
}

/**
 * Names written as Excel stores them: functions and cells in capitals, and
 * a tab's name in quotes, without which Excel reads one such as Q1 as a cell.
 */
const written = ({ kind, text }: Token): string => {
  if (kind === "name") {
    return text.toUpperCase();
  }
  if (kind !== "cell") {
    return text;
  }
  const end = text.lastIndexOf("!") + 1;
  const cell = text.slice(end).toUpperCase();
  if (end === 0) {
    return cell;
  }
  const tab = text.slice(0, end - 1);
  return `${tab.startsWith("'") ? tab : `'${tab}'`}!${cell}`;
};

/**
 * `formula`, with or without its `=`, in tab `tab` of the tabs named
 * `tabs`; throws {@link FormulaError} for one that can't be read.
 */
export const readFormula = (
  formula: string,
  tabs: readonly string[],
  tab: number
): Formula => {
  if (formula.length > formulaLimits.length) {
    throw new FormulaError("#NAME?", "it is too long");
  }
  const tokens = tokensOf(formula.trim().replace(/^=/u, ""));
  return {
    node: new Reader(tokens, tabs, tab).whole(),
    text: tokens.map(written).join(""),
  };
};

/** The cells `node` reads: one by one, or a range as its corners. */
export const readsOf = (node: FormulaNode): RangeNode[] => {
  const reads: RangeNode[] = [];
  const left: FormulaNode[] = [node];
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    if (next.kind === "cell") {
      reads.push({ kind: "range", from: next.at, to: next.at });
    } else if (next.kind === "range") {
      reads.push(next);
    } else if (next.kind === "call") {
      left.push(...next.parts);
    } else if (next.kind === "operator") {
      left.push(next.left, next.right);
    } else if (next.kind !== "value") {
      left.push(next.of);
    }
  }
  return reads;
};

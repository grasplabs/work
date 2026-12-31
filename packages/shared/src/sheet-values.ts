import type { SheetErrorCode } from "./sheet-errors.ts";
import { daysOf, isSheetError } from "./sheet-formulas.ts";
import type {
  CellPlace,
  FormulaNode,
  FormulaOperator,
  SheetError,
  SheetValue,
} from "./sheet-formulas.ts";

// What a formula (sheet-formulas.ts) comes to, by Excel's own rules: a text
// that is no number in a sum of cells counts for nothing, two texts are the
// same whatever their case, and a number keeps 15 digits.

/** Gives the value of a cell; an empty or absent one is `null`. */
export type ReadCell = (place: CellPlace) => SheetValue;

/** Told of work beyond reading cells, in cells' worth; throws where a sheet's is too much. */
export type CountWork = (more: number) => void;

/** The longest text a cell holds, in Excel: one joined past it would double with every row. */
const longestText = 32_767;

/** The longest condition with `*` or `?` in it, in Excel. */
const longestPattern = 255;

/** How many steps of comparing a text with a pattern take as long as reading one cell. */
const stepsPerRead = 4;

/** A value that is no error. */
type Plain = Exclude<SheetValue, SheetError>;

const failed = (error: SheetErrorCode): SheetError => ({ error });

/** A number with the noise of binary fractions off, as Excel keeps 15 digits. */
const exact = (value: number): number => Number(value.toPrecision(15));

/** How two numbers compare in Excel's 15 digits; only near ones need those worked out. */
const difference = (one: number, two: number): number => {
  const apart = one - two;
  return Math.abs(apart) > Math.abs(one) * 1e-13
    ? apart
    : exact(one) - exact(two);
};

const numberOf = (value: SheetValue): SheetError | number => {
  if (typeof value === "number") {
    return value;
  }
  if (value === null) {
    return 0;
  }
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (typeof value === "string") {
    const text = value.trim();
    return /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/iu.test(text)
      ? Number(text)
      : failed("#VALUE!");
  }
  return value;
};

const textOf = (value: Plain): string => {
  if (typeof value === "boolean") {
    return value ? "TRUE" : "FALSE";
  }
  return typeof value === "number" ? String(exact(value)) : (value ?? "");
};

const finite = (value: number): SheetError | number =>
  Number.isFinite(value) ? value : failed("#NUM!");

const kinds = ["number", "string", "boolean"];

/** An empty cell beside `other`: nothing, in its kind. */
const emptyAs = (value: Plain, other: Plain): Plain => {
  if (value !== null) {
    return value;
  }
  if (typeof other === "string") {
    return "";
  }
  return typeof other === "boolean" ? false : 0;
};

/** How `left` and `right` compare: a number before a text before a truth, texts whatever their case. */
const compared = (left: Plain, right: Plain): number => {
  const one = emptyAs(left, right);
  const two = emptyAs(right, left);
  if (typeof one !== typeof two) {
    return kinds.indexOf(typeof one) - kinds.indexOf(typeof two);
  }
  if (typeof one === "number" && typeof two === "number") {
    return difference(one, two);
  }
  const first = textOf(one).toLowerCase();
  const second = textOf(two).toLowerCase();
  if (first === second) {
    return 0;
  }
  return first < second ? -1 : 1;
};

const orders: Record<string, (order: number) => boolean> = {
  "=": (order) => order === 0,
  "<>": (order) => order !== 0,
  "<": (order) => order < 0,
  "<=": (order) => order <= 0,
  ">": (order) => order > 0,
  ">=": (order) => order >= 0,
};

const sums: Record<string, (one: number, two: number) => SheetError | number> =
  {
    "+": (one, two) => finite(one + two),
    "-": (one, two) => finite(one - two),
    "*": (one, two) => finite(one * two),
    "/": (one, two) => (two === 0 ? failed("#DIV/0!") : finite(one / two)),
    "^": (one, two) => finite(one ** two),
  };

/**
 * Whether `text` is as `pattern` says, `*` any run and `?` any one
 * character, in one pass back and forth: each step of it is counted, as a
 * text of one letter over and over takes thousands.
 */
const isLike = (text: string, pattern: string, count: CountWork): boolean => {
  let steps = 0;
  let at = 0;
  let next = 0;
  let star = -1;
  let from = 0;
  while (at < text.length) {
    steps += 1;
    if (pattern[next] === "*") {
      star = next;
      from = at;
      next += 1;
    } else if (pattern[next] === "?" || pattern[next] === text[at]) {
      next += 1;
      at += 1;
    } else if (star === -1) {
      break;
    } else {
      next = star + 1;
      from += 1;
      at = from;
    }
  }
  count(Math.floor(steps / stepsPerRead));
  while (pattern[next] === "*") {
    next += 1;
  }
  return at === text.length && next === pattern.length;
};

const conditionPattern = /^(?<sign><=|>=|<>|[<=>])?(?<words>.*)$/su;

/** What a condition's words name that isn't a text: a number, a share, a day or a truth. */
const namedBy = (words: string): boolean | number | undefined => {
  const name = words.trim();
  if (/^(?:true|false)$/iu.test(name)) {
    return name.toLowerCase() === "true";
  }
  const share = name.endsWith("%");
  const number = numberOf(share ? name.slice(0, -1) : name);
  if (name !== "" && typeof number === "number") {
    return share ? number / 100 : number;
  }
  return daysOf(name);
};

/** What a condition such as `">100"` or `"Open"` asks of a cell. */
const conditionOf = (
  condition: Plain,
  count: CountWork
): ((value: SheetValue) => boolean) => {
  const { sign = "=", words = "" } =
    conditionPattern.exec(textOf(condition))?.groups ?? {};
  const meets = orders[sign] ?? (() => false);
  const wanted = namedBy(words);
  if (typeof wanted === "boolean") {
    return (value) =>
      typeof value === "boolean"
        ? meets(Number(value) - Number(wanted))
        : sign === "<>";
  }
  if (typeof wanted === "number") {
    return (value) => {
      // A text that reads as the number is the same, but never more or less.
      const number =
        typeof value === "string" && (sign === "=" || sign === "<>")
          ? namedBy(value)
          : value;
      return typeof number === "number"
        ? meets(difference(number, wanted))
        : sign === "<>";
    };
  }
  if (sign === "=" || sign === "<>") {
    const pattern = words.toLowerCase();
    const wild = /[*?]/u.test(pattern);
    if (wild && pattern.length > longestPattern) {
      return () => false;
    }
    return (value) => {
      const same =
        pattern === ""
          ? value === null || value === ""
          : typeof value === "string" &&
            isLike(value.toLowerCase(), pattern, count);
      return same === (sign === "=");
    };
  }
  return (value) => typeof value === "string" && meets(compared(value, words));
};

/** `value` rounded by `how` to `digits` after the point, as it reads in decimals. */
const rounded = (
  value: number,
  digits: number,
  how: (value: number) => number
): SheetError | number => {
  const scale = 10 ** Math.max(-300, Math.min(300, Math.trunc(digits)));
  const size = how(exact(Math.abs(value) * scale)) / scale;
  return finite(value < 0 ? -size : size);
};

/** The functions of one or two numbers. */
const ofNumbers: Record<
  string,
  (one: number, two: number) => SheetError | number
> = {
  ABS: (one) => Math.abs(one),
  INT: (one) => Math.floor(exact(one)),
  MOD: (one, two) =>
    two === 0
      ? failed("#DIV/0!")
      : exact(one - two * Math.floor(exact(one / two))),
  POWER: (one, two) => finite(one ** two),
  ROUND: (one, two) => rounded(one, two, Math.round),
  ROUNDDOWN: (one, two) => rounded(one, two, Math.floor),
  ROUNDUP: (one, two) => rounded(one, two, Math.ceil),
  SQRT: (one) => (one < 0 ? failed("#NUM!") : Math.sqrt(one)),
};

const sumOf = (values: readonly number[]): number => {
  let sum = 0;
  for (const value of values) {
    sum += value;
  }
  return sum;
};

const averageOf = (values: readonly number[]): SheetError | number =>
  values.length === 0
    ? failed("#DIV/0!")
    : finite(sumOf(values) / values.length);

const inOrder = (values: readonly number[]): number[] =>
  values.toSorted((one, two) => one - two);

/** The functions of all the numbers in their parts. */
const ofMany: Record<
  string,
  (values: readonly number[]) => SheetError | number
> = {
  AVERAGE: averageOf,
  MAX: (values) => inOrder(values).at(-1) ?? 0,
  MEDIAN: (values) => {
    const sorted = inOrder(values);
    const above = sorted[Math.floor(sorted.length / 2)];
    const below = sorted[Math.floor((sorted.length - 1) / 2)];
    return above === undefined || below === undefined
      ? failed("#NUM!")
      : (above + below) / 2;
  },
  MIN: (values) => inOrder(values)[0] ?? 0,
  SUM: (values) => finite(sumOf(values)),
};

type Parts = readonly FormulaNode[];

/** The cells at `flags`' places that are numbers, or the first error among them. */
const numbersAt = (
  cells: readonly SheetValue[],
  flags: readonly boolean[]
): SheetError | number[] => {
  const numbers: number[] = [];
  for (const [index, cell] of cells.entries()) {
    if (flags[index] === true) {
      if (isSheetError(cell)) {
        return cell;
      }
      if (typeof cell === "number") {
        numbers.push(cell);
      }
    }
  }
  return numbers;
};

/** What `operator` makes of the values beside it. */
const operated = (
  operator: FormulaOperator,
  left: SheetValue,
  right: SheetValue
): SheetValue => {
  if (isSheetError(left)) {
    return left;
  }
  if (isSheetError(right)) {
    return right;
  }
  if (operator === "&") {
    const joined = textOf(left) + textOf(right);
    return joined.length > longestText ? failed("#VALUE!") : joined;
  }
  const meets = orders[operator];
  if (meets !== undefined) {
    return meets(compared(left, right));
  }
  const one = numberOf(left);
  const two = numberOf(right);
  if (typeof one !== "number") {
    return one;
  }
  return typeof two === "number"
    ? (sums[operator]?.(one, two) ?? failed("#NAME?"))
    : two;
};

/** Works formulas out, each cell they read given by `read`. */
class Worker {
  readonly #read: ReadCell;
  readonly #count: CountWork;
  /** The functions that read their parts in a way of their own. */
  readonly #own: Record<string, (parts: Parts) => SheetValue> = {
    AND: (parts) => this.#truths(parts, (values) => values.every(Boolean)),
    AVERAGEIF: ([range, asked, summed]) =>
      this.#summedWhere(summed ?? range, [range, asked], averageOf),
    COUNT: (parts) =>
      this.#cells(parts).filter((cell) => typeof cell === "number").length,
    COUNTA: (parts) =>
      this.#cells(parts).filter((cell) => cell !== null).length,
    COUNTIF: (parts) => this.#countedWhere(parts),
    COUNTIFS: (parts) => this.#countedWhere(parts),
    IF: ([asked, then, otherwise]) => {
      const truth = numberOf(this.value(asked));
      if (typeof truth !== "number") {
        return truth;
      }
      if (truth !== 0) {
        return this.value(then);
      }
      return otherwise === undefined ? false : this.value(otherwise);
    },
    IFERROR: ([asked, otherwise]) => {
      const value = this.value(asked);
      return isSheetError(value) ? this.value(otherwise) : value;
    },
    NOT: ([asked]) => {
      const truth = numberOf(this.value(asked));
      return typeof truth === "number" ? truth === 0 : truth;
    },
    OR: (parts) => this.#truths(parts, (values) => values.some(Boolean)),
    SUMIF: ([range, asked, summed]) =>
      this.#summedWhere(summed ?? range, [range, asked], sumOf),
    SUMIFS: ([summed, ...pairs]) => this.#summedWhere(summed, pairs, sumOf),
    SUMPRODUCT: (parts) => this.#products(parts),
    VLOOKUP: (parts) => this.#looked(parts),
  };

  constructor(read: ReadCell, count: CountWork) {
    this.#read = read;
    this.#count = count;
  }

  /** What `part` comes to; a part left out is empty. */
  value(part: FormulaNode | undefined): SheetValue {
    if (part === undefined) {
      return null;
    }
    switch (part.kind) {
      case "value": {
        return part.value;
      }
      case "cell": {
        return this.#read(part.at);
      }
      case "range": {
        return failed("#VALUE!");
      }
      case "minus":
      case "percent": {
        const value = numberOf(this.value(part.of));
        if (typeof value !== "number") {
          return value;
        }
        return part.kind === "minus" ? -value : value / 100;
      }
      case "operator": {
        return operated(
          part.operator,
          this.value(part.left),
          this.value(part.right)
        );
      }
      case "call": {
        return this.#called(part.name, part.parts);
      }
      default: {
        return failed("#NAME?");
      }
    }
  }

  #called(name: string, parts: Parts): SheetValue {
    const own = this.#own[name];
    if (own !== undefined) {
      return own(parts);
    }
    const many = ofMany[name];
    if (many !== undefined) {
      const numbers = this.#numbers(parts);
      return Array.isArray(numbers) ? many(numbers) : numbers;
    }
    const one = numberOf(this.value(parts[0]));
    const two = numberOf(this.value(parts[1]));
    if (typeof one !== "number") {
      return one;
    }
    return typeof two === "number"
      ? (ofNumbers[name]?.(one, two) ?? failed("#NAME?"))
      : two;
  }

  /** The cells of `parts`, row by row; a value given itself is one of them. */
  #cells(parts: readonly (FormulaNode | undefined)[]): SheetValue[] {
    const cells: SheetValue[] = [];
    for (const part of parts) {
      if (part?.kind === "range") {
        const { from, to } = part;
        for (let { row } = from; row <= to.row; row += 1) {
          for (let { column } = from; column <= to.column; column += 1) {
            cells.push(this.#read({ tab: from.tab, row, column }));
          }
        }
      } else {
        cells.push(this.value(part));
      }
    }
    return cells;
  }

  /** The numbers in `parts`: of cells only what is a number, of a value given itself what reads as one. */
  #numbers(parts: Parts): SheetError | number[] {
    const numbers: number[] = [];
    for (const part of parts) {
      const ofCells = part.kind === "range" || part.kind === "cell";
      for (const cell of this.#cells([part])) {
        const value = ofCells ? cell : numberOf(cell);
        if (isSheetError(value)) {
          return value;
        }
        if (typeof value === "number") {
          numbers.push(value);
        }
      }
    }
    return numbers;
  }

  /** Which cells of `pairs`, a range and its condition by turns, meet every condition. */
  #meeting(
    pairs: readonly (FormulaNode | undefined)[]
  ): SheetError | boolean[] {
    let met: boolean[] | undefined;
    for (let at = 0; at < pairs.length; at += 2) {
      if (pairs[at + 1] === undefined) {
        return failed("#VALUE!");
      }
      const condition = this.value(pairs[at + 1]);
      if (isSheetError(condition)) {
        return condition;
      }
      const meets = conditionOf(condition, this.#count);
      const cells = this.#cells([pairs[at]]).map((cell) => meets(cell));
      if (met !== undefined && met.length !== cells.length) {
        return failed("#VALUE!");
      }
      met =
        met?.map((before, index) => before && cells[index] === true) ?? cells;
    }
    return met ?? [];
  }

  #countedWhere(pairs: Parts): SheetValue {
    const met = this.#meeting(pairs);
    return Array.isArray(met) ? met.filter(Boolean).length : met;
  }

  #summedWhere(
    summed: FormulaNode | undefined,
    pairs: readonly (FormulaNode | undefined)[],
    how: (values: readonly number[]) => SheetError | number
  ): SheetValue {
    const met = this.#meeting(pairs);
    if (!Array.isArray(met)) {
      return met;
    }
    const cells = this.#cells([summed]);
    if (cells.length !== met.length) {
      return failed("#VALUE!");
    }
    const numbers = numbersAt(cells, met);
    return Array.isArray(numbers) ? how(numbers) : numbers;
  }

  #products(parts: Parts): SheetValue {
    const columns = parts.map((part) => this.#cells([part]));
    const [first = []] = columns;
    if (columns.some(({ length }) => length !== first.length)) {
      return failed("#VALUE!");
    }
    let sum = 0;
    for (const index of first.keys()) {
      let product = 1;
      for (const column of columns) {
        const cell = column[index] ?? null;
        if (isSheetError(cell)) {
          return cell;
        }
        product *= typeof cell === "number" ? cell : 0;
      }
      sum += product;
    }
    return finite(sum);
  }

  /** What `how` makes of the truths in `parts`: texts and empty cells of a range count for nothing. */
  #truths(parts: Parts, how: (values: boolean[]) => boolean): SheetValue {
    const values: boolean[] = [];
    for (const part of parts) {
      for (const cell of this.#cells([part])) {
        if (
          cell !== null &&
          !(part.kind === "range" && typeof cell === "string")
        ) {
          const truth = numberOf(cell);
          if (typeof truth !== "number") {
            return truth;
          }
          values.push(truth !== 0);
        }
      }
    }
    return values.length === 0 ? failed("#VALUE!") : how(values);
  }

  /** The cell of a table's column in the first row that begins with a value. */
  #looked([key, table, column, near]: Parts): SheetValue {
    const wanted = this.value(key);
    if (isSheetError(wanted)) {
      return wanted;
    }
    const at = numberOf(this.value(column));
    // Only the exact match: a near one is right only in a sorted table.
    if (
      table?.kind !== "range" ||
      typeof at !== "number" ||
      numberOf(this.value(near)) !== 0
    ) {
      return failed("#VALUE!");
    }
    const { from, to } = table;
    const found = from.column + Math.trunc(at) - 1;
    if (found < from.column || found > to.column) {
      return failed("#REF!");
    }
    for (let { row } = from; row <= to.row; row += 1) {
      const cell = this.#read({ ...from, row });
      if (
        cell !== null &&
        !isSheetError(cell) &&
        typeof cell === typeof wanted &&
        compared(cell, wanted) === 0
      ) {
        return this.#read({ tab: from.tab, row, column: found });
      }
    }
    return failed("#N/A");
  }
}

/** What `node` comes to, each cell it reads given by `read`; an empty cell read alone is 0, as Excel shows it. */
export const workedOut = (
  node: FormulaNode,
  read: ReadCell,
  count: CountWork
): SheetValue => new Worker(read, count).value(node) ?? 0;

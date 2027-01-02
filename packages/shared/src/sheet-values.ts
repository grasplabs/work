import { FormulaError } from "./sheet-errors.ts";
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

/** The longest text a condition or a lookup compares with, in Excel. */
const longestPattern = 255;

/** How many steps of comparing a text with a pattern take as long as reading one cell. */
const stepsPerRead = 4;

/** A value that is no error. */
type Plain = Exclude<SheetValue, SheetError>;

const failed = (error: SheetErrorCode): SheetError => ({ error });

/**
 * Why a formula isn't worked out here though Excel would make something of
 * it: thrown past any `IFERROR` round it, so it is told of and left out of
 * the file, never shown as one thing here and another there.
 */
const unsupported = (why: string): FormulaError =>
  new FormulaError("#VALUE!", why);

/** A number with the noise of binary fractions off, as Excel keeps 15 digits. */
const exact = (value: number): number => Number(value.toPrecision(15));

/** How two numbers compare in Excel's 15 digits; only near ones need those worked out. */
const difference = (one: number, two: number): number => {
  const apart = one - two;
  return Math.abs(apart) > Math.abs(one) * 1e-13
    ? apart
    : exact(one) - exact(two);
};

const writtenNumber =
  /^(?<digits>[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)\s*(?<share>%)?$/iu;

/** `value` as a number: a text as Excel reads it, a share or a day too. */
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
    const { digits, share } = writtenNumber.exec(value.trim())?.groups ?? {};
    const read =
      digits === undefined
        ? daysOf(value.trim())
        : Number(digits) / (share === undefined ? 1 : 100);
    return read !== undefined && Number.isFinite(read)
      ? read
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
  const number = numberOf(name);
  return typeof number === "number" ? number : undefined;
};

/** Whether a text is `words`, whatever its case, `*` in them any run and `?` any one character. */
const isText = (
  words: string,
  count: CountWork
): ((value: SheetValue) => boolean) => {
  const pattern = words.toLowerCase();
  if (pattern.length > longestPattern) {
    throw unsupported(
      `a text it compares with is longer than ${longestPattern} characters`
    );
  }
  if (/~[*?~]/u.test(pattern)) {
    throw unsupported('"~" before "*" or "?" is not known here');
  }
  return (value) =>
    typeof value === "string" && isLike(value.toLowerCase(), pattern, count);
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
    const isSame =
      words === ""
        ? (value: SheetValue) => value === null || value === ""
        : isText(words, count);
    return (value) => isSame(value) === (sign === "=");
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
  const scaled = exact(Math.abs(value) * scale);
  if (!Number.isFinite(scaled)) {
    // More digits than it has: it is round already.
    return value;
  }
  const size = how(scaled) / scale;
  return finite(value < 0 ? 0 - size : size);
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
      : finite(exact(one - two * Math.floor(exact(one / two)))),
  POWER: (one, two) => finite(one ** two),
  ROUND: (one, two) => rounded(one, two, Math.round),
  ROUNDDOWN: (one, two) => rounded(one, two, Math.floor),
  ROUNDUP: (one, two) => rounded(one, two, Math.ceil),
  SQRT: (one) => (one < 0 ? failed("#NUM!") : Math.sqrt(one)),
};

/** What is kept of numbers while they are read one by one: never the numbers. */
interface Tally {
  count: number;
  sum: number;
  least: number;
  most: number;
}

const nothingYet = (): Tally => ({
  count: 0,
  sum: 0,
  least: Number.POSITIVE_INFINITY,
  most: Number.NEGATIVE_INFINITY,
});

const add = (tally: Tally, value: number) => {
  tally.count += 1;
  tally.sum += value;
  tally.least = Math.min(tally.least, value);
  tally.most = Math.max(tally.most, value);
};

const sumOf = ({ sum }: Tally): SheetError | number => finite(sum);

const averageOf = ({ count, sum }: Tally): SheetError | number =>
  count === 0 ? failed("#DIV/0!") : finite(sum / count);

/** The functions of all the numbers in their parts. */
const ofMany: Record<string, (tally: Tally) => SheetError | number> = {
  AVERAGE: averageOf,
  MAX: ({ count, most }) => (count === 0 ? 0 : most),
  MIN: ({ count, least }) => (count === 0 ? 0 : least),
  SUM: sumOf,
};

/** The most numbers held at once, for what needs them all side by side. */
const mostHeld = 100_000;

const medianOf = (values: readonly number[]): SheetError | number => {
  const sorted = values.toSorted((one, two) => one - two);
  const above = sorted[Math.floor(sorted.length / 2)];
  const below = sorted[Math.floor((sorted.length - 1) / 2)];
  if (above === undefined || below === undefined) {
    return failed("#NUM!");
  }
  const middle = (above + below) / 2;
  // Two of the largest numbers add up to more than a number holds.
  return Number.isFinite(middle) ? middle : above / 2 + below / 2;
};

type Parts = readonly FormulaNode[];

/** Whether a part names cells, whose texts count for nothing, or is a value given itself. */
const isRead = (kind: FormulaNode["kind"]): boolean =>
  kind === "range" || kind === "cell";

/** The cells a part names: a range, or a single cell as one. */
type Area = Extract<FormulaNode, { kind: "range" }>;

const areaOf = (part: FormulaNode | undefined): Area | undefined => {
  if (part?.kind === "cell") {
    return { kind: "range", from: part.at, to: part.at };
  }
  return part?.kind === "range" ? part : undefined;
};

/** The cells of a part that may be nothing else. */
const cellsOnly = (part: FormulaNode | undefined): Area => {
  const area = areaOf(part);
  if (area === undefined) {
    throw unsupported("a value stands where only a range may");
  }
  return area;
};

const isSameShape = (one: Area, other: Area): boolean =>
  one.to.row - one.from.row === other.to.row - other.from.row &&
  one.to.column - one.from.column === other.to.column - other.from.column;

/** A range and what is asked of its cells. */
interface Condition {
  area: Area;
  meets: (value: SheetValue) => boolean;
}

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

/** The numbers of `cells` times each other: what is no number counts as none. */
const productOf = (cells: readonly SheetValue[]): SheetError | number => {
  let product = 1;
  for (const cell of cells) {
    if (isSheetError(cell)) {
      return cell;
    }
    product *= typeof cell === "number" ? cell : 0;
  }
  return finite(product);
};

/** Works formulas out, each cell they read given by `read`. */
class Worker {
  readonly #read: ReadCell;
  readonly #count: CountWork;
  /** The functions that read their parts in a way of their own. */
  readonly #own: Record<string, (parts: Parts) => SheetValue> = {
    AND: (parts) => this.#truths(parts, ({ least }) => least === 1),
    AVERAGEIF: (parts) => this.#talliedIf(parts, averageOf),
    COUNT: (parts) =>
      // Of a value given itself also what reads as a number.
      this.#counted(
        parts,
        (cell, { kind }) =>
          typeof (isRead(kind) || cell === null ? cell : numberOf(cell)) ===
          "number"
      ),
    COUNTA: (parts) => this.#counted(parts, (cell) => cell !== null),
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
    MEDIAN: (parts) => {
      const held: number[] = [];
      const error = this.#numbers(parts, (value) => {
        if (held.length === mostHeld) {
          this.#count(Number.POSITIVE_INFINITY);
        }
        held.push(value);
      });
      return error ?? medianOf(held);
    },
    NOT: ([asked]) => {
      const truth = numberOf(this.value(asked));
      return typeof truth === "number" ? truth === 0 : truth;
    },
    OR: (parts) => this.#truths(parts, ({ most }) => most === 1),
    SUMIF: (parts) => this.#talliedIf(parts, sumOf),
    SUMIFS: ([summed, ...pairs]) => this.#talliedWhere(summed, pairs, sumOf),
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
        throw unsupported("a range stands where one value is wanted");
      }
      case "minus":
      case "percent": {
        const value = numberOf(this.value(part.of));
        if (typeof value !== "number") {
          return value;
        }
        // Never the zero below zero, which would show as "-0".
        return part.kind === "minus" ? 0 - value : value / 100;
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
      const tally = nothingYet();
      const error = this.#numbers(parts, (value) => {
        add(tally, value);
      });
      return error ?? many(tally);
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

  /**
   * Tells `visit` of each cell of `parts`, row by row, a value given itself
   * as one of them, until it gives an error. One by one, as a range may
   * name far more cells than the sheet has.
   */
  #each(
    parts: Parts,
    visit: (cell: SheetValue, part: FormulaNode) => SheetError | undefined
  ): SheetError | undefined {
    for (const part of parts) {
      if (part.kind === "range") {
        const { from, to } = part;
        for (let { row } = from; row <= to.row; row += 1) {
          for (let { column } = from; column <= to.column; column += 1) {
            const error = visit(
              this.#read({ tab: from.tab, row, column }),
              part
            );
            if (error !== undefined) {
              return error;
            }
          }
        }
      } else {
        const error = visit(this.value(part), part);
        if (error !== undefined) {
          return error;
        }
      }
    }
    return undefined;
  }

  #counted(
    parts: Parts,
    counts: (cell: SheetValue, part: FormulaNode) => boolean
  ): number {
    let count = 0;
    this.#each(parts, (cell, part) => {
      count += counts(cell, part) ? 1 : 0;
    });
    return count;
  }

  /** Tells `take` of the numbers in `parts`: of cells only what is a number, of a value given itself what reads as one. */
  #numbers(
    parts: Parts,
    take: (value: number) => void
  ): SheetError | undefined {
    return this.#each(parts, (cell, { kind }) => {
      const value = isRead(kind) ? cell : numberOf(cell);
      if (typeof value === "number") {
        take(value);
      }
      return isSheetError(value) ? value : undefined;
    });
  }

  /** `pairs`, a range and its condition by turns: all of one shape. */
  #conditions(pairs: Parts): Condition[] | SheetError {
    const conditions: Condition[] = [];
    const areas = pairs.filter((_, at) => at % 2 === 0).map(cellsOnly);
    for (const [at, area] of areas.entries()) {
      const asked = pairs[at * 2 + 1];
      if (asked === undefined) {
        throw unsupported("each range needs its condition");
      }
      const condition = this.value(asked);
      if (isSheetError(condition)) {
        return condition;
      }
      if (!isSameShape(conditions[0]?.area ?? area, area)) {
        return failed("#VALUE!");
      }
      conditions.push({ area, meets: conditionOf(condition, this.#count) });
    }
    return conditions;
  }

  /** Tells `visit` of each place, from the first cell of a range, whose cells meet every one of `conditions`. */
  #meeting(
    conditions: readonly Condition[],
    visit: (row: number, column: number) => SheetError | undefined
  ): SheetError | undefined {
    const [first] = conditions;
    if (first === undefined) {
      return undefined;
    }
    const { from, to } = first.area;
    for (let row = 0; row <= to.row - from.row; row += 1) {
      for (let column = 0; column <= to.column - from.column; column += 1) {
        const error = conditions.every(({ area, meets }) =>
          meets(this.#at(area, row, column))
        )
          ? visit(row, column)
          : undefined;
        if (error !== undefined) {
          return error;
        }
      }
    }
    return undefined;
  }

  /** The cell `row` rows and `column` columns past the first of an area. */
  #at({ from }: Area, row: number, column: number): SheetValue {
    return this.#read({
      tab: from.tab,
      row: from.row + row,
      column: from.column + column,
    });
  }

  #countedWhere(pairs: Parts): SheetValue {
    const conditions = this.#conditions(pairs);
    if (!Array.isArray(conditions)) {
      return conditions;
    }
    let count = 0;
    this.#meeting(conditions, () => {
      count += 1;
    });
    return count;
  }

  /** The one condition of `SUMIF` and `AVERAGEIF`, on the cells they add up or on others beside them. */
  #talliedIf(
    [range, asked, summed]: Parts,
    how: (tally: Tally) => SheetError | number
  ): SheetValue {
    if (range === undefined || asked === undefined) {
      throw unsupported("a range needs its condition");
    }
    // Excel stretches the second to the first, past what the formula names.
    if (!isSameShape(cellsOnly(range), cellsOnly(summed ?? range))) {
      throw unsupported("its two ranges need the same size");
    }
    return this.#talliedWhere(summed ?? range, [range, asked], how);
  }

  #talliedWhere(
    summed: FormulaNode | undefined,
    pairs: Parts,
    how: (tally: Tally) => SheetError | number
  ): SheetValue {
    const area = cellsOnly(summed);
    const conditions = this.#conditions(pairs);
    if (!Array.isArray(conditions)) {
      return conditions;
    }
    const [first] = conditions;
    if (first === undefined || !isSameShape(area, first.area)) {
      return failed("#VALUE!");
    }
    const tally = nothingYet();
    const error = this.#meeting(conditions, (row, column) => {
      const cell = this.#at(area, row, column);
      if (typeof cell === "number") {
        add(tally, cell);
      }
      return isSheetError(cell) ? cell : undefined;
    });
    return error ?? how(tally);
  }

  #products(parts: Parts): SheetValue {
    // Each a range, or a value of its own, worked out first: one that names
    // a range inside a sum isn't known here, whatever stands beside it.
    const factors = parts.map((part) => {
      const area = areaOf(part);
      return { area, value: area === undefined ? this.value(part) : null };
    });
    const areas = factors.flatMap(({ area }) => area ?? []);
    const [first] = areas;
    const rows = first === undefined ? 1 : first.to.row - first.from.row + 1;
    const columns =
      first === undefined ? 1 : first.to.column - first.from.column + 1;
    // A value alone is as one cell.
    if (
      (areas.length < factors.length && rows * columns !== 1) ||
      !areas.every((area) => isSameShape(area, first ?? area))
    ) {
      return failed("#VALUE!");
    }
    let sum = 0;
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const product = productOf(
          factors.map(({ area, value }) =>
            area === undefined ? value : this.#at(area, row, column)
          )
        );
        if (typeof product !== "number") {
          return product;
        }
        sum += product;
      }
    }
    return finite(sum);
  }

  /** What `how` makes of the truths in `parts`, each 1 or 0: texts and empty cells of a range count for nothing. */
  #truths(parts: Parts, how: (tally: Tally) => boolean): SheetValue {
    const tally = nothingYet();
    const error = this.#each(parts, (cell, { kind }) => {
      const counts =
        cell !== null && !(isRead(kind) && typeof cell === "string");
      const truth = counts ? numberOf(cell) : undefined;
      if (typeof truth === "number") {
        add(tally, truth === 0 ? 0 : 1);
      }
      return typeof truth === "object" ? truth : undefined;
    });
    return error ?? (tally.count === 0 ? failed("#VALUE!") : how(tally));
  }

  /** The cell of a table's column in the first row that begins with a value. */
  #looked([key, table, column, near]: Parts): SheetValue {
    const area = cellsOnly(table);
    const nearly = near === undefined ? 1 : numberOf(this.value(near));
    if (typeof nearly !== "number") {
      return nearly;
    }
    // A near match is right only in a sorted table, which nobody checks.
    if (nearly !== 0) {
      throw unsupported(
        "VLOOKUP looks only for an exact match: end it with FALSE"
      );
    }
    const wanted = this.value(key) ?? 0;
    const at = numberOf(this.value(column));
    if (isSheetError(wanted)) {
      return wanted;
    }
    if (typeof at !== "number") {
      return at;
    }
    const { from, to } = area;
    const found = from.column + Math.trunc(at) - 1;
    if (found < from.column) {
      return failed("#VALUE!");
    }
    if (found > to.column) {
      return failed("#REF!");
    }
    const isWanted =
      typeof wanted === "string"
        ? isText(wanted, this.#count)
        : (cell: SheetValue) =>
            cell !== null &&
            !isSheetError(cell) &&
            typeof cell === typeof wanted &&
            compared(cell, wanted) === 0;
    for (let { row } = from; row <= to.row; row += 1) {
      if (isWanted(this.#read({ ...from, row }))) {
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

import { sentLine } from "@grasp-os/shared/pasted-mail";
import type { Card } from "@grasp-os/shared/teammates";
import { teammateText } from "@grasp-os/shared/teammates";
import { parse as parseCsv } from "csv-parse/sync";
import { z } from "zod";

import type { Reference } from "./teammate-writing.ts";

// A quote's prices. The model reads the request and the price lists and
// proposes each line as data; nothing here understands either. It checks:
// what was proposed stands literally in the request and in one row of a
// file, no number of the request or of that row is left unexplained, and no
// other row fits the same words. The sums are made here, on minor units.
// Whatever doesn't hold is a question for the reviewer, and one question
// withholds the total: a wrong one may never look checked. So every rule
// errs towards asking, and what a mistaken or misled model could still get
// past them (the reading of a number word or a plural) is told to the
// reviewer with the row it came from (`Card["lines"]`).

/** One product of the request, as the model proposes it. */
export const quoteLine = z.strictObject({
  /** The words of the request it answers, number and unit included. */
  asked: z.string().min(1),
  /** The number in those words, as written there. */
  written: z.string().min(1),
  quantity: z.int().positive(),
  /** The price list's row, copied whole, and what in it is what. */
  row: z.string().nullable(),
  name: z.string().nullable(),
  price: z.string().nullable(),
  currency: z.string().nullable(),
  /** What the price is for, if that isn't one piece. */
  per: z.string().nullable(),
  /** Every other row that could be meant as well, copied whole. */
  others: z.array(z.string()),
});
export type QuoteLine = z.infer<typeof quoteLine>;
type Question = Card["questions"][number];

const languages = ["en", "de", "nl", "es", "fr"] as const;
/** What price lists here are mostly in, which a "$" is taken for first. */
const common = ["EUR", "USD", "GBP", "CHF", "CAD", "AUD", "JPY"];
const currencies = new Set([...common, ...Intl.supportedValuesOf("currency")]);
/** The currencies a sign can stand for: "$" for a good many. */
const signs = (() => {
  const signed = new Map<string, Set<string>>();
  for (const currency of currencies) {
    const sign = new Intl.NumberFormat("en", {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
    })
      .formatToParts(1)
      .find(({ type }) => type === "currency")?.value;
    if (sign !== undefined) {
      signed.set(sign, (signed.get(sign) ?? new Set()).add(currency));
    }
  }
  return signed;
})();

const folded = (word: string) =>
  word.normalize("NFD").replaceAll(/\p{M}/gu, "").toLowerCase();

/** What the currencies price lists here use are called: "euro", "dollars". */
const namedCurrencies = (() => {
  const named = new Map<string, Set<string>>();
  for (const currency of common) {
    for (const language of languages) {
      const format = new Intl.NumberFormat(language, {
        style: "currency",
        currency,
        currencyDisplay: "name",
      });
      for (const count of [1, 2]) {
        // The noun alone: a list says "dollar", not "US dollars".
        const noun = format
          .formatToParts(count)
          .find(({ type }) => type === "currency")
          ?.value.split(/\s+/u)
          .map(folded)
          .find((word) =>
            /^(?:euro|dol|pound|pfund|pond|libra|livre|fran|yen)/u.test(word)
          );
        if (noun !== undefined) {
          named.set(noun, (named.get(noun) ?? new Set()).add(currency));
        }
      }
    }
  }
  return named;
})();

const plain = (text: string) => text.replaceAll(/\s+/gu, " ").trim();
/** Whole numbers as they stand in a text, thousands and decimals included. */
const numberIn =
  /(?<!\d)\d{1,3}(?:[   ]\d{3})+(?:[.,]\d+)?(?!\d)|\d+(?:[.,'’]\d+)*/gu;
const numbersOf = (text: string) =>
  [...text.matchAll(numberIn)].map(({ 0: value, index }) => ({
    value,
    index,
  }));

/** What says "a piece", which changes nothing about a count. Any other unit is asked about. */
const pieces = new Set(
  "per,pro,por,par,each,piece,pieces,pcs,unit,units,stuk,stuks,stuck,stucke,stk,pieza,piezas,unidad,unidades,unite,unites".split(
    ","
  )
);
const wordsOf = (text: string): string[] => {
  const words = (text.match(/\p{L}[\p{L}\p{M}]*/gu) ?? [])
    .map(folded)
    .filter((word) => word !== "x" && !pieces.has(word));
  // "of", "de" and "à" tell nothing, unless there is nothing else ("TV").
  const long = words.filter((word) => word.length > 2);
  return long.length > 0 ? long : words;
};

type Alike = (a: string, b: string) => boolean;
const shared = (a: string, b: string) => {
  let at = 0;
  while (at < a.length && a[at] === b[at]) {
    at += 1;
  }
  return at;
};
/** The same word, or one with an ending more: "chair" and "chairs". */
const same: Alike = (a, b) =>
  a === b ||
  (Math.min(a.length, b.length) > 2 &&
    shared(a, b) === Math.min(a.length, b.length) &&
    Math.abs(a.length - b.length) < 3);
/** One that changed its ending as well: "shelf" and "shelves", "luz" and "luces". */
const near: Alike = (a, b) =>
  shared(a, b) > 1 &&
  shared(a, b) * 2 >= Math.min(a.length, b.length) &&
  Math.abs(a.length - b.length) < 4;
const holds = (row: string[], words: string[], alike: Alike) =>
  words.length > 0 &&
  words.every((word) => row.some((other) => alike(word, other)));

/** The counts that can be read in one way only: "1.000" is a thousand, "2,5" none. */
const countOf = (value: string) => {
  const digits = /^\d{1,3}(?:[.,'’   ]\d{3})+$/u.test(value)
    ? value.replaceAll(/\D/gu, "")
    : value;
  return /^\d+$/u.test(digits) ? Number(digits) : null;
};

/** An amount in minor units, or null when it can be read in two ways. */
const money = (value: string, currency: string) => {
  // A lone separator with three trailing digits can mean either a
  // thousands group or a decimal fraction. Require an unambiguous form.
  if (/^\d+[.,]\d{3}$/u.test(value)) {
    return null;
  }
  let bare = value;
  if (/^\d{1,3}(?:[   '’]\d{3})+(?:[,.]\d+)?$/u.test(value)) {
    bare = value.replaceAll(/[   '’]/gu, "");
  } else if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/u.test(value)) {
    bare = value.replaceAll(".", "");
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/u.test(value)) {
    bare = value.replaceAll(",", "");
  }
  if (!/^\d+(?:[.,]\d+)?$/u.test(bare)) {
    return null;
  }
  const digits =
    new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2;
  const [whole, fraction = ""] = bare.split(/[.,]/u);
  const minor = Number(whole + fraction.padEnd(digits, "0"));
  return fraction.length <= digits && Number.isSafeInteger(minor)
    ? { minor, scale: 10 ** digits }
    : null;
};

interface Mark {
  index: number;
  end: number;
  /** The currencies it can stand for. */
  fits: ReadonlySet<string>;
}
/** The currencies a text names. */
const marksIn = (text: string): Mark[] =>
  [...text.matchAll(/\p{Sc}|\p{L}+/gu)].flatMap(({ 0: word, index }) => {
    const end = index + word.length;
    const fits = signs.get(word) ?? namedCurrencies.get(folded(word));
    if (fits) {
      return [{ index, end, fits }];
    }
    // "TOP" and "CUP" are currencies too: a code counts by a number, or alone in its cell.
    const before = text.slice(0, index);
    const after = text.slice(end);
    return currencies.has(word) &&
      (/\d[^\p{L}\p{N}]{0,2}$/u.test(before) ||
        /^[^\p{L}\p{N}]{0,4}\d/u.test(after) ||
        (/(?:^|[;,|\t("])\s*$/u.test(before) &&
          /^\s*(?:$|[;,|\t)"])/u.test(after)))
      ? [{ index, end, fits: new Set([word]) }]
      : [];
  });
const currencyOf = (marks: Mark[]) =>
  marks.length === 0
    ? undefined
    : [...currencies].find((currency) =>
        marks.every(({ fits }) => fits.has(currency))
      );

interface Row {
  file: number;
  text: string;
  cells: string[];
  words: string[];
  /** The file's own currency, for a row that names none. */
  currency: string | undefined;
}
const cellsOf = (type: string, row: string): string[] => {
  if (row.includes("|")) {
    return row.split("|").map(plain).filter(Boolean);
  }
  for (const delimiter of type === "csv" ? [";", "\t", ","] : ["\t"]) {
    try {
      const [cells = []] = z
        .array(z.array(z.string()))
        .parse(parseCsv(row, { delimiter, trim: true }));
      if (cells.length > 1) {
        return cells.map(plain);
      }
    } catch {
      // A quoted field of a comma-separated row can hold a semicolon.
    }
  }
  return [plain(row)];
};
/** The rows of a file that may hold a price: any with a number in a table, elsewhere those that say so. */
const rowsOf = ({ type, text }: Reference, file: number): Row[] => {
  const lines = [...new Set(text.replace(/^\uFEFF/u, "").split("\n"))];
  // "Price EUR" above a column says it for every row.
  const currency = currencyOf(
    lines.flatMap((line) =>
      /\d/u.test(line) ? marksIn(line) : marksIn(line.replaceAll(/\s+/gu, ","))
    )
  );
  return lines
    .filter(
      (line) =>
        /\d/u.test(line) &&
        (type === "csv" ||
          line.includes("|") ||
          marksIn(line).length > 0 ||
          /\d[.,]\d\d(?!\d)/u.test(line))
    )
    .map((line) => {
      const cells = cellsOf(type, line);
      return {
        file,
        text: plain(line),
        cells,
        words: wordsOf(cells.join(" ")),
        currency,
      };
    });
};
const amountsOf = ({ cells }: Pick<Row, "cells">) =>
  cells.flatMap((cell, at) =>
    numbersOf(cell).map((number) => ({ ...number, cell, at }))
  );

/** A row read as far as it reads in one way: what a question names it by, never what a quote is made from. */
const priced = (row: Row) => {
  const text = row.cells.join(" ; ");
  const marks = marksIn(text);
  const currency = marks.length > 0 ? currencyOf(marks) : row.currency;
  const numbers = numbersOf(text);
  const beside = numbers.filter(({ index, value }) =>
    marks.some(
      (mark) =>
        /^[^\p{L}\p{N}]*$/u.test(text.slice(mark.end, index)) ||
        /^[^\p{L}\p{N}]*$/u.test(text.slice(index + value.length, mark.index))
    )
  );
  const decimal = numbers.filter(({ value }) => /[.,]\d\d$/u.test(value));
  const [amount] =
    [beside, decimal, numbers].find(({ length }) => length === 1) ?? [];
  const value =
    currency === undefined || amount === undefined
      ? null
      : money(amount.value, currency);
  if (currency === undefined || amount === undefined || value === null) {
    return null;
  }
  const start = Math.min(amount.index, ...marks.map(({ index }) => index));
  const item =
    row.cells.length > 1
      ? row.cells.find(
          (cell) => wordsOf(cell).length > 0 && !marksIn(cell).length
        )
      : plain(text.slice(0, start));
  return item === undefined || wordsOf(item).length === 0
    ? null
    : { item, currency, ...value };
};
/**
 * Whether a number is only what the row is filed under: the end of a word
 * ("ST-100", but not "x4"), or in a cell of its own a long number that
 * every row has another of. A pack size is neither, and is asked about.
 */
const isCode = (
  { cell, at, index, value }: ReturnType<typeof amountsOf>[number],
  rows: Row[]
) => {
  const before = /[^\s()]*$/u.exec(cell.slice(0, index))?.[0] ?? "";
  if (/^\p{L}/u.test(before) && !/^x$/iu.test(before)) {
    return true;
  }
  const column = rows.map(({ cells }) => cells[at] ?? "");
  return (
    cell === value &&
    column.length > 1 &&
    column.every((each) => /^\d{4,}$/u.test(each)) &&
    new Set(column).size === column.length
  );
};

interface Span {
  start: number;
  end: number;
}
/** Where `words` stand in the request, whole and outside what was found before. */
const spanOf = (task: string, words: string, taken: Span[]): Span | null => {
  if (words === "") {
    return null;
  }
  const numbers = numbersOf(task);
  for (
    let start = task.indexOf(words);
    start !== -1;
    start = task.indexOf(words, start + 1)
  ) {
    const end = start + words.length;
    const cuts =
      /[\p{L}\p{N}]{2}/u.test(task.slice(Math.max(0, start - 1), start + 1)) ||
      /[\p{L}\p{N}]{2}/u.test(task.slice(end - 1, end + 1)) ||
      // "10-15 chairs" are not 15.
      (/^\d/u.test(words) &&
        /\d\s*[-–/]\s*$/u.test(task.slice(Math.max(0, start - 12), start))) ||
      numbers.some(
        ({ index, value }) =>
          (index < start && index + value.length > start) ||
          (index < end && index + value.length > end)
      );
    if (!cuts && !taken.some((span) => span.start < end && start < span.end)) {
      return { start, end };
    }
  }
  return null;
};
/** What ends the phrase before it, or only joins the next product to it. */
const joins = /^[^\S\n]*(?:$|\n|[^\s\p{L}(]|(?:and|und|en|y|e|et)\s)/iu;

interface Priced {
  row: Row;
  item: string;
  currency: string;
  minor: number;
  scale: number;
}
/** How many the request says, or null where that isn't as the line has it. */
const countIn = (asked: string, { written, quantity }: QuoteLine) => {
  const numbers = numbersOf(asked);
  const [said, ...more] = numbersOf(written);
  if (said) {
    const at = numbers.findIndex(({ value }) => value === said.value);
    return more.length === 0 && at !== -1 && countOf(said.value) === quantity
      ? {
          rest: numbers.toSpliced(at, 1),
          words: asked.replace(said.value, " "),
        }
      : null;
  }
  // A number word is the model's to read: the reviewer is told how it did.
  const word = plain(written);
  return spanOf(asked, word, [])
    ? { rest: numbers, words: asked.replace(word, " ") }
    : null;
};
interface Doubt {
  why: Question["why"];
  rows: Row[];
}
/** The one row that answers `words`, and its product's name, or why it isn't one. */
const rowFor = (
  line: QuoteLine,
  words: string[],
  rows: Row[]
): Doubt | { row: Row; item: string } => {
  const row = rows.find(({ text }) => text === plain(line.row ?? ""));
  const alike = !row || holds(row.words, words, same) ? same : near;
  const named = new Set(line.others.map(plain));
  const others = [
    ...new Map(
      rows
        .filter(
          (other) =>
            other.text !== row?.text &&
            (named.has(other.text) || holds(other.words, words, alike))
        )
        .map((other) => [other.text, other])
    ).values(),
  ];
  if (!row) {
    return { why: others.length > 1 ? "several" : "missing", rows: others };
  }
  const name = teammateText(120).safeParse(plain(line.name ?? ""));
  if (
    !name.success ||
    !row.cells.join(" ").includes(name.data) ||
    !holds(row.words, words, near) ||
    !wordsOf(name.data).some((word) => words.some((each) => near(each, word)))
  ) {
    return { why: "missing", rows: [row] };
  }
  return others.length > 0
    ? { why: "several", rows: [row, ...others] }
    : { row, item: name.data };
};
/** Whether the row's price is for something else than what is counted. */
const isOtherUnit = (
  { per }: QuoteLine,
  row: Row,
  words: string[],
  asked: string,
  after: string
) => {
  // The word right after "pens: 5" is what they are counted in.
  const counted =
    /\d\W*$/u.test(asked) && !joins.test(after)
      ? wordsOf(/^[\s(]*(?<unit>\p{L}+)/u.exec(after)?.groups?.unit ?? "")
      : [];
  // "Per box" says so by itself, also where the model left it out.
  const said = [
    ...row.text.matchAll(/(?<!\p{L})(?:per|pro|par|por)\s+(?<unit>\p{L}+)/giu),
  ].map(({ groups }) => groups?.unit ?? "");
  return (
    counted.some((word) => !row.words.some((each) => near(word, each))) ||
    wordsOf([per ?? "", ...said].join(" ")).some(
      (word) => ![...words, ...counted].some((each) => near(word, each))
    )
  );
};
/** One line held against the request and the rows, or why it is asked about instead. */
const read = (
  line: QuoteLine,
  asked: string,
  after: string,
  rows: Row[]
): Doubt | Priced => {
  const count = countIn(asked, line);
  const words = wordsOf(count?.words ?? "");
  if (!count || words.length === 0) {
    return { why: "unread", rows: [] };
  }
  const found = rowFor(line, words, rows);
  if ("why" in found) {
    return found;
  }
  const { row, item } = found;
  const numbers = amountsOf(row);
  const [amount, ...more] = numbersOf(line.price ?? "");
  const at = numbers.findIndex(({ value }) => value === amount?.value);
  const currency = line.currency ?? "";
  const marks = marksIn(row.cells.join(" ; "));
  const isIn =
    marks.length === 0
      ? row.currency === currency
      : marks.every(({ fits }) => fits.has(currency));
  const value =
    amount && more.length === 0 && at !== -1 && isIn && currencies.has(currency)
      ? money(amount.value, currency)
      : null;
  if (!value) {
    return { why: "price", rows: [row] };
  }
  // A pack size, a tier, a second price or a size nobody asked for.
  const file = rows.filter((each) => each.file === row.file);
  const known = count.rest.map((number) => number.value);
  const isExplained =
    known.every((number) => numbers.some((each) => each.value === number)) &&
    numbers
      .toSpliced(at, 1)
      .every((number) => known.includes(number.value) || isCode(number, file));
  return isExplained && !isOtherUnit(line, row, words, asked, after)
    ? { row, item, currency, ...value }
    : { why: "unit", rows: [row] };
};

/** Numbers and listed products of the request that no line answers. */
const unanswered = (
  task: string,
  spans: Span[],
  other: string[],
  rows: Row[],
  asked: string[][]
): string[] => {
  const left: string[] = [];
  // When a pasted mail was sent orders nothing, whether or not the model says so.
  const told: Span[] = [...task.matchAll(sentLine)].map(
    ({ index, 0: line }) => ({ start: index, end: index + line.length })
  );
  for (const words of other.map(plain)) {
    const span = spanOf(task, words, [...spans, ...told]);
    if (span) {
      told.push(span);
      // "10 chairs last year", beside the 5 chairs that are quoted.
      if (asked.some((product) => holds(wordsOf(words), product, near))) {
        left.push(words);
      }
    }
  }
  for (const { index, value } of numbersOf(task)) {
    if (
      ![...spans, ...told].some(
        ({ start, end }) => start <= index && index + value.length <= end
      )
    ) {
      left.push(
        /^\S+(?:[^\S\n]+\p{L}+){0,3}/u.exec(task.slice(index))?.[0] ?? value
      );
    }
  }
  let rest = task;
  for (const { start, end } of spans) {
    rest = rest.slice(0, start) + " ".repeat(end - start) + rest.slice(end);
  }
  // Each word once, folded before the rows: a list may have thousands.
  const words = [...new Set(rest.match(/\p{L}[\p{L}\p{M}]*/gu))].map(
    (word) => ({ word, fold: folded(word) })
  );
  for (const row of rows) {
    const product = wordsOf(priced(row)?.item ?? "");
    if (!asked.some((each) => holds(row.words, each, near))) {
      const found = product.map(
        (each) => words.find(({ fold }) => same(fold, each))?.word
      );
      if (found.length > 0 && found.every((word) => word !== undefined)) {
        left.push(found.join(" "));
      }
    }
  }
  return [...new Set(left)];
};

/** The files that should hold prices, or were needed to, and hold none that is clear. */
const unreadIn = (files: Reference[], rows: Row[], wanting: boolean) =>
  files.flatMap(({ type, text }, file) => {
    const own = rows.filter((row) => row.file === file);
    const list =
      wanting ||
      type === "csv" ||
      text.trim() === "" ||
      own.some((row) => marksIn(row.text).length > 0);
    return list && !own.some((row) => priced(row) !== null) ? [file] : [];
  });

export interface Quote {
  matches: Card["lines"];
  questions: Question[];
  uncounted: string[];
  unmatched: string[];
  /** Whether it is for doubt between readings, not for want of a price. */
  ambiguous: boolean;
  unreadableFiles: string[];
  priceFiles: number[];
  block: string;
}
/** What a draft that quotes nothing has of it. */
export const noQuote: Quote = {
  matches: [],
  questions: [],
  uncounted: [],
  unmatched: [],
  ambiguous: false,
  unreadableFiles: [],
  priceFiles: [],
  block: "",
};
const totals = {
  en: "Total",
  fr: "Total",
  es: "Total",
  de: "Gesamt",
  nl: "Totaal",
};
export const quote = (
  {
    lines,
    uncounted,
    language,
  }: {
    lines: QuoteLine[];
    uncounted: string[];
    language: (typeof languages)[number];
  },
  request: string,
  files: Reference[]
): Quote => {
  // Line ends stay: a number there ends its line.
  const task = request.split("\n").map(plain).join("\n");
  const rows = files.flatMap(rowsOf);
  const questions: Question[] = [];
  const unmatched = new Set<string>();
  const unclear = new Set<number>();
  const ask = (asked: string, why: Question["why"], about: Row[] = []) => {
    questions.push({
      asked,
      why,
      rows: about.map(({ file, text }) => ({ file, text })),
    });
    unmatched.add(asked);
    if (why === "price") {
      for (const { file } of about) {
        unclear.add(file);
      }
    }
    if (why === "several" || why === "currency" || why === "repeated") {
      for (const row of about.map(priced)) {
        if (row) {
          unmatched.add(`${row.item} ${row.currency} ${row.minor / row.scale}`);
        }
      }
    }
  };
  const spans: Span[] = [];
  const answered: string[][] = [];
  const priceLines: {
    asked: string;
    quantity: number;
    read: Priced;
  }[] = [];
  for (const line of lines) {
    const span = spanOf(task, plain(line.asked), spans);
    if (!span) {
      ask(request, "unread");
      continue;
    }
    spans.push(span);
    const asked = task.slice(span.start, span.end);
    answered.push(wordsOf(asked.replace(plain(line.written), " ")));
    const found = read(line, asked, task.slice(span.end), rows);
    if ("why" in found) {
      ask(asked, found.why, found.rows);
      continue;
    }
    const [first] = priceLines;
    if (priceLines.some(({ read: { row } }) => row.text === found.row.text)) {
      ask(asked, "repeated", [found.row]);
    } else if (first && first.read.currency !== found.currency) {
      ask(asked, "currency", [first.read.row, found.row]);
    } else {
      priceLines.push({ asked, quantity: line.quantity, read: found });
    }
  }
  if (lines.length === 0) {
    ask(request, "missing");
  } else {
    for (const asked of unanswered(task, spans, uncounted, rows, answered)) {
      ask(asked, "unread");
    }
  }
  for (const file of unreadIn(files, rows, unmatched.size > 0)) {
    unclear.add(file);
  }
  const matches = priceLines.map(
    ({ asked, quantity, read: { row, item } }) => ({
      asked,
      // A row that says more than its name is told whole.
      item: row.words.every(
        (word) =>
          wordsOf(item).includes(word) ||
          currencies.has(word.toUpperCase()) ||
          namedCurrencies.has(word)
      )
        ? item
        : row.text,
      quantity,
      file: row.file,
      row: row.text,
    })
  );
  let total = 0;
  const block = priceLines.map(
    ({ quantity, read: { item, minor, scale, currency } }) => {
      total += minor * quantity;
      const format = new Intl.NumberFormat(language, {
        style: "currency",
        currency,
        currencyDisplay: "narrowSymbol",
      });
      return {
        row: `${item} × ${quantity} × ${format.format(minor / scale)} = ${format.format((minor * quantity) / scale)}`,
        total: `${totals[language]} ${format.format(total / scale)}`,
      };
    }
  );
  if (!Number.isSafeInteger(total)) {
    ask(request, "price");
  }
  return {
    matches,
    questions,
    uncounted: uncounted.map(plain).filter((words) => task.includes(words)),
    unmatched: [...unmatched],
    ambiguous: questions.some(
      ({ why }) => why !== "missing" && why !== "price"
    ),
    unreadableFiles: [...unclear]
      .toSorted((a, b) => a - b)
      .flatMap((file) => files[file]?.name ?? []),
    priceFiles: [...new Set(matches.map(({ file }) => file))].toSorted(
      (a, b) => a - b
    ),
    block:
      questions.length > 0 || unclear.size > 0
        ? ""
        : [...block.map(({ row }) => row), block.at(-1)?.total].join("\n"),
  };
};

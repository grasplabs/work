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
// withholds the total: a wrong one may never look checked. Only a product
// that no file so much as mentions keeps the prices of the others in, and
// stands below their total as not included. So every rule
// errs towards asking, and what a mistaken or misled model could still get
// past them (the reading of a number word or a plural) is told to the
// reviewer with the row it came from (`Card["lines"]`).

/** One product of the request, as the model proposes it. */
export const quoteLine = z.strictObject({
  /** The words of the request it answers, number and unit included. */
  asked: z.string().min(1),
  /** The number in those words, as written there. None in a question for the price alone. */
  written: z.string().min(1).nullable(),
  quantity: z.int().positive().nullable(),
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

/** What a subject says besides the product: that it is a mail, and about a price. */
const subjectWords = new Set(
  "fwd,offerte,offerteaanvraag,aanvraag,prijs,prijzen,prijsopgave,graag,voor,quote,quotation,request,price,prices,pricing,for,please,angebot,anfrage,angebotsanfrage,preis,preise,preisanfrage,bitte,fur,devis,demande,prix,pour,presupuesto,solicitud,precio,precios,para,cotizacion".split(
    ","
  )
);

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

type Tax = "excl" | "incl";
/** "Not", and what stands between it and "including". */
const taxNot = String.raw`(?<!\p{L})(?:do(?:es)?n['’]t|isn['’]t|aren['’]t|not|no|niet|nicht|non)\s+`;
const taxName = String.raw`(?:\d+(?:[.,]\d+)?\s?%\s*)?(?:btw|vat|mwst|ust|tva|iva)(?!\p{L})`;
const taxForms: [Tax, RegExp][] = [
  [
    "excl",
    new RegExp(
      String.raw`(?<!\p{L})(?:ex|zzgl|zuz|hors|sin|ohne|zonder|without|plus)\p{L}*\.?\s*${taxName}|(?<!\p{L})${taxName}\s+(?:ex|no|non|nicht|niet)(?:\p{L}*\.?)`,
      "iu"
    ),
  ],
  ["excl", /(?<!\p{L})H\.?T(?!\p{L})/u],
  [
    "excl",
    new RegExp(
      String.raw`${taxNot}(?:in[ck]l\p{L}*\.?\s*${taxName}|TTC(?!\p{L}))`,
      "iu"
    ),
  ],
  [
    "incl",
    new RegExp(
      String.raw`(?<!${taxNot})(?<!\p{L})(?:in[ck]l|mit|met|con|with|avec)\p{L}*\.?\s*${taxName}|(?<!\p{L})${taxName}\s+(?:in[ck]l|compris)\p{L}*`,
      "iu"
    ),
  ],
  ["incl", new RegExp(String.raw`(?<!${taxNot})(?<!\p{L})TTC(?!\p{L})`, "u")],
];
/** Whether `text` says that a price is without VAT, or with it. */
const taxesIn = (text: string): Tax[] =>
  taxForms.flatMap(([tax, form]) => (form.test(text) ? [tax] : []));

/** What a company pays itself, which no customer is told. */
const buying =
  /(?<!\p{L})(?:inkoop|kostprijs|purchas|buying|cost\s?price|einkauf|selbstkosten|(?:prix\s)?d['’]achat|(?:precio\s(?:de\s)?)?(?:compra|coste))/iu;
/** A price for a box or a pack, over a column: "Doosprijs", "Price (box)". */
const packed =
  /(?<!\p{L})(?:box(?:es)?(?!\p{L})|doos|dozen(?!\p{L})|karton|carton|caja|boîte|pack(?!\p{L})|pak(?!\p{L})|pallet|palette)/iu;

/** A name, all the words of it: of "Voorbeeld Kantoor BV", "Kantoor" alone is nobody's. */
const fullName = String.raw`(?<!\p{L})\p{Lu}[\p{L}\p{M}\d&'’.-]*(?:\s+(?:&\s+)?\p{Lu}[\p{L}\p{M}\d&'’.-]*)*`;
const legalForm = String.raw`,?\s+(?:B\.?V|N\.?V|V\.?O\.?F|GmbH|AG|UG|OHG|GbR|S\.?A\.?R\.?L|S\.?A(?:\.?S)?|S\.?L(?:\.?U)?|Ltd|LLC|LLP|PLC|Inc|Corp)(?![\p{L}\d])\.?`;
/** A company, by its legal form: "Desk (Voorbeeld BV)". */
const company = new RegExp(`(?<name>${fullName}${legalForm})`, "gu");
/** Whom or what a product is for, where that has a name: "Desk for Voorbeeld". */
const meantFor = new RegExp(
  String.raw`(?:^(?:For|Voor|Para|Pour|Für)|(?<!\p{L})(?:for|voor|para|pour|für))\s+(?:(?:the|de|het|die|das|den|la|le|el)\s+)?(?<name>${fullName}(?:${legalForm})?)`,
  "gu"
);
const legalForms = new RegExp(legalForm, "gu");
/** What stands over a column of customers. */
const customers =
  /^(?:customer|client|klant|afnemer|kund(?:e|en|in)|cliente)s?(?:\s?na(?:me|am))?$/iu;

interface Row {
  file: number;
  text: string;
  cells: string[];
  words: string[];
  /** The file's own currency, for a row that names none. */
  currency: string | undefined;
  /** What its file says of VAT beside its rows, and above its columns. */
  taxes: Tax[];
  headings: string[][];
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
  // "All prices excl. 21% VAT" goes for each row too, and "per 100" for its column.
  const taxes = lines
    .filter((line) => !/\d/u.test(line.replaceAll(/\d+(?:[.,]\d+)?\s?%/gu, "")))
    .flatMap(taxesIn);
  const headings = lines
    .map((line) => cellsOf(type, line))
    .filter(
      (cells) =>
        cells.length > 1 &&
        !cells.some((cell) => /^\P{L}*\d\P{L}*$/u.test(cell))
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
        taxes,
        headings,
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
    : { item, currency, price: amount.value, ...value };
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
  tax: Tax | undefined;
  currency: string;
  minor: number;
  scale: number;
}
/** How many the request says, or null where that isn't as the line has it. */
const countIn = (asked: string, { written, quantity }: QuoteLine) => {
  const numbers = numbersOf(asked);
  if (written === null || quantity === null) {
    return written === quantity ? { rest: numbers, words: asked } : null;
  }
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
  /** Nothing in any file is like it: the others can be priced without it. */
  absent?: true;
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
  above: string,
  { words, asked, after }: Wish
) => {
  // The word right after "pens: 5" is what they are counted in.
  const counted =
    /\d\W*$/u.test(asked) && !joins.test(after)
      ? wordsOf(/^[\s(]*(?<unit>\p{L}+)/u.exec(after)?.groups?.unit ?? "")
      : [];
  // "Per box" says so by itself, also where the model left it out.
  const said = [
    ...`${row.text} ${above}`.matchAll(
      /(?<!\p{L})(?:per|pro|par|por)\s+(?<unit>\p{L}+)/giu
    ),
  ].map(({ groups }) => groups?.unit ?? "");
  return (
    /(?:(?<!\p{L})(?:per|pro|par|por)\s+|\/\s*)(?!1(?!\d))\d/iu.test(above) ||
    ([above, ...row.cells.filter((cell) => wordsOf(cell).length === 1)].some(
      (text) => packed.test(text)
    ) &&
      !packed.test(asked)) ||
    counted.some((word) => !row.words.some((each) => near(word, each))) ||
    wordsOf([per ?? "", ...said].join(" ")).some(
      (word) => ![...words, ...counted].some((each) => near(word, each))
    )
  );
};
/** Whether no file has a word on it, also in a heading, or as "on request", which is no row with a price. */
const isAbsent = (
  { row, price, others }: QuoteLine,
  words: string[],
  files: Reference[]
) =>
  row === null &&
  price === null &&
  others.length === 0 &&
  !files.some(({ text }) =>
    text.split("\n").some((each) => holds(wordsOf(each), words, near))
  );
/** What a line asks for, as the request has it. */
interface Wish {
  asked: string;
  /** What follows it there. */
  after: string;
  words: string[];
  /** Its numbers that aren't its count. */
  known: string[];
}
/** The price in the row a line is for, or why it is asked about instead. */
const priceIn = (
  line: QuoteLine,
  { row, item }: { row: Row; item: string },
  wish: Wish,
  rows: Row[]
): Doubt | Priced => {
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
  // What stands over the column the price is in.
  const column = numbers[at]?.at ?? 0;
  const above = row.headings.map((cells) => cells[column] ?? "").join(" ; ");
  const [tax, ...taxes] = new Set(
    [taxesIn(row.text), taxesIn(above), row.taxes].find(
      ({ length }) => length > 0
    )
  );
  if (
    !value ||
    taxes.length > 0 ||
    buying.test(above) ||
    (buying.test(row.text) && !buying.test(wish.asked))
  ) {
    return { why: "price", rows: [row] };
  }
  // A pack size, a tier, a second price or a size nobody asked for.
  const file = rows.filter((each) => each.file === row.file);
  const { known } = wish;
  const isExplained =
    known.every((number) => numbers.some((each) => each.value === number)) &&
    numbers
      .toSpliced(at, 1)
      .every((number) => known.includes(number.value) || isCode(number, file));
  return isExplained && !isOtherUnit(line, row, above, wish)
    ? { row, item, tax, currency, ...value }
    : { why: "unit", rows: [row] };
};
/** What a line asks for, or null where the request doesn't say. */
const wishIn = (
  line: QuoteLine,
  asked: string,
  after: string,
  subject: string
): Wish | null => {
  const count = countIn(asked, line);
  if (!count) {
    return null;
  }
  let numbers = count.rest;
  let words = wordsOf(count.words);
  if (words.length === 0 && numbers.length === 0) {
    // "40 pieces", of what the subject names. Its own numbers, and any word
    // that isn't in the row, are asked about as if they stood in the request.
    numbers = numbersOf(subject);
    words = wordsOf(subject).filter((word) => !subjectWords.has(word));
  }
  const known = numbers.map(({ value }) => value);
  return words.length > 0 ? { asked, after, words, known } : null;
};
/** So many products a question for a price is answered with: of more, it is asked which are meant. */
const pricesMost = 5;
/** One line held against the request and the rows: its price, one for each product that fits where no number was asked for, or why it is asked about instead. */
const read = (
  line: QuoteLine,
  asked: string,
  after: string,
  subject: string,
  rows: Row[],
  files: Reference[]
): Doubt | Priced[] => {
  const wish = wishIn(line, asked, after, subject);
  if (!wish) {
    return { why: "unread", rows: [] };
  }
  const { words } = wish;
  const found = rowFor(line, words, rows);
  if (!("why" in found)) {
    const one = priceIn(line, found, wish, rows);
    return "why" in one ? one : [one];
  }
  if (found.rows.length === 0 && isAbsent(line, words, files)) {
    return { ...found, absent: true };
  }
  if (
    line.quantity !== null ||
    found.why !== "several" ||
    found.rows.length > pricesMost
  ) {
    return found;
  }
  const each: Priced[] = [];
  for (const row of found.rows) {
    const { item = "", price = null, currency = null } = priced(row) ?? {};
    // Whose price it is, or what for, stands beside the name: nobody chose this row.
    const isMore = row.cells.some(
      (cell) =>
        cell !== item && wordsOf(cell).length > 0 && marksIn(cell).length === 0
    );
    const one = priceIn(
      { ...line, price, currency },
      { row, item },
      wish,
      rows
    );
    // Two prices under one name tell nobody which is which.
    if (
      isMore ||
      "why" in one ||
      each.some((other) => other.item === one.item)
    ) {
      return found;
    }
    each.push(one);
  }
  return each;
};

/** The customers a row has its price for, as it names them. */
const customersOf = ({ row, item }: Priced): string[] =>
  row.cells.flatMap((cell, at) => {
    if (row.headings.some((cells) => customers.test(cells[at] ?? ""))) {
      return cell === "" ? [] : [cell];
    }
    return cell.includes(item) || item.includes(cell)
      ? [...cell.matchAll(company), ...cell.matchAll(meantFor)].flatMap(
          ({ groups }) => groups?.name ?? []
        )
      : [];
  });
/**
 * Whether a row names somebody `mail` doesn't: another customer's price,
 * whose name goes to nobody else either. All of the name counts, but for its
 * legal form: a word of it can stand in any request.
 */
const isAnothers = (one: Priced, mail: string[]) =>
  customersOf(one)
    .map((name) => wordsOf(name.replaceAll(legalForms, "")))
    .some(
      (name) =>
        name.length > 0 &&
        !name.every((word) => mail.some((each) => same(each, word)))
    );
/** `found`, or a question where a row of it is another customer's. */
const oursOf = (found: Doubt | Priced[], mail: string[]): Doubt | Priced[] =>
  "why" in found || !found.some((one) => isAnothers(one, mail))
    ? found
    : {
        why: found.length > 1 ? "several" : "missing",
        rows: found.map(({ row }) => row),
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
  const told: Span[] = [];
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
  /** Whom the list has a price of `matches` for. Anybody can write that name in a mail. */
  customers: string[];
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
  customers: [],
  block: "",
};
const totals = {
  en: "Total",
  fr: "Total",
  es: "Total",
  de: "Gesamt",
  nl: "Totaal",
};
const perPiece = {
  en: "each",
  fr: "l’unité",
  es: "la unidad",
  de: "pro Stück",
  nl: "per stuk",
};
const taxWords = {
  excl: {
    en: "excl. VAT",
    fr: "HT",
    es: "IVA no incluido",
    de: "zzgl. MwSt.",
    nl: "excl. btw",
  },
  incl: {
    en: "incl. VAT",
    fr: "TTC",
    es: "IVA incluido",
    de: "inkl. MwSt.",
    nl: "incl. btw",
  },
};
const notIncluded = {
  en: "Not included",
  fr: "Non compris",
  es: "No incluido",
  de: "Nicht enthalten",
  nl: "Niet inbegrepen",
};
interface PriceLine {
  asked: string;
  quantity: number | null;
  read: Priced;
}
/** The prices as they go below the reply: what is counted with its total, what that leaves out, and what was only asked for. */
const blockOf = (
  lines: PriceLine[],
  absent: string[],
  language: (typeof languages)[number]
) => {
  const counted: string[] = [];
  const prices: string[] = [];
  let total = 0;
  let sum = "";
  for (const { quantity, read: one } of lines) {
    const { item, tax, minor, scale, currency } = one;
    const taxed = tax === undefined ? "" : taxWords[tax][language];
    const format = new Intl.NumberFormat(language, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
    });
    const price = format.format(minor / scale);
    if (quantity === null) {
      const said = `${item}: ${price} ${perPiece[language]}`;
      prices.push([said, taxed].filter(Boolean).join(", "));
    } else {
      total += minor * quantity;
      counted.push(
        `${item} × ${quantity} × ${price} = ${format.format((minor * quantity) / scale)}`
      );
      sum =
        `${totals[language]} ${format.format(total / scale)} ${taxed}`.trim();
    }
  }
  const left =
    absent.length > 0 ? `${notIncluded[language]}: ${absent.join(", ")}` : "";
  const text = [...counted, sum, left, ...prices].filter(Boolean).join("\n");
  return { total, text };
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
  { subject, task: request }: { subject: string; task: string },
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
  const absent: string[] = [];
  const mail = wordsOf(`${subject}\n${task}`);
  const spans: Span[] = [];
  const answered: string[][] = [];
  const priceLines: PriceLine[] = [];
  for (const line of lines) {
    const span = spanOf(task, plain(line.asked), spans);
    if (!span) {
      ask(request, "unread");
      continue;
    }
    spans.push(span);
    const asked = task.slice(span.start, span.end);
    answered.push(wordsOf(asked.replace(plain(line.written ?? ""), " ")));
    const found = oursOf(
      read(line, asked, task.slice(span.end), subject, rows, files),
      mail
    );
    if ("why" in found) {
      ask(asked, found.why, found.rows);
      if (found.absent) {
        absent.push(asked);
      }
      continue;
    }
    const { quantity } = line;
    // Prices that aren't added up may stand in two currencies.
    const first = priceLines.find((other) => other.quantity !== null);
    for (const one of found) {
      if (priceLines.some(({ read: { row } }) => row.text === one.row.text)) {
        ask(asked, "repeated", [one.row]);
      } else if (
        quantity !== null &&
        first &&
        (first.read.currency !== one.currency || first.read.tax !== one.tax)
      ) {
        ask(asked, "currency", [first.read.row, one.row]);
      } else {
        priceLines.push({ asked, quantity, read: one });
      }
    }
  }
  if (lines.length === 0) {
    ask(request, "missing");
  } else {
    for (const asked of unanswered(task, spans, uncounted, rows, answered)) {
      ask(asked, "unread");
    }
  }
  // With nothing priced, what is missing may stand in a file nobody could read.
  const isWanting =
    questions.length > (priceLines.length > 0 ? absent.length : 0);
  for (const file of unreadIn(files, rows, isWanting)) {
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
  const { total, text } = blockOf(priceLines, absent, language);
  if (!Number.isSafeInteger(total)) {
    ask(request, "price");
  }
  const isPriced =
    priceLines.length > 0 &&
    questions.length === absent.length &&
    unclear.size === 0;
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
    customers: [
      ...new Set(priceLines.flatMap(({ read: one }) => customersOf(one))),
    ],
    block: isPriced ? text : "",
  };
};

/** The amounts `text` names with a currency beside them, each the same however it is laid out. */
const pricesIn = (text: string) => {
  const marks = marksIn(text);
  return numbersOf(text).flatMap(({ value, index }) => {
    const end = index + value.length;
    const mark = marks.find(
      (each) =>
        (each.end <= index &&
          /^[^\S\n]?$/u.test(text.slice(each.end, index))) ||
        (end <= each.index &&
          /^(?:,-)?[^\S\n]?$/u.test(text.slice(end, each.index)))
    );
    const currency = mark && currencyOf([mark]);
    return mark === undefined || currency === undefined
      ? []
      : [
          {
            start: Math.min(index, mark.index),
            end: Math.max(end, mark.end),
            shown: text.slice(
              Math.min(index, mark.index),
              Math.max(end, mark.end)
            ),
            key: `${currency} ${money(value, currency)?.minor ?? value}`,
          },
        ];
  });
};
/** The prices `body` names, as it writes them. */
export const pricesNamed = (body: string): string[] => [
  ...new Set(pricesIn(body).map(({ shown }) => shown)),
];
const isCurrency = (word: string) =>
  currencies.has(word.toUpperCase()) || namedCurrencies.has(word);
/**
 * `body` without the prices the company's own words name, for a reply that
 * prices no line. Any other stays in, and so does each one where the request
 * or the reply is about a product of a list: that price comes from its row,
 * as a purchase price or the lowest one to take is in the company's words too.
 */
export const withoutOwnPrices = (
  body: string,
  request: string,
  ours: readonly string[],
  files: Reference[]
): string => {
  const about = wordsOf(`${request}\n${body}`);
  const isListed = files.flatMap(rowsOf).some((row) =>
    // Also of a row whose price can't be read: that one is asked about.
    wordsOf(priced(row)?.item ?? row.cells.join(" ")).some(
      (word) => !isCurrency(word) && about.some((each) => same(each, word))
    )
  );
  if (isListed) {
    return body;
  }
  const lists = new Set(files.map(({ text }) => text));
  const own = new Set(
    ours
      .filter((text) => !lists.has(text))
      .flatMap(pricesIn)
      .map(({ key }) => key)
  );
  let rest = body;
  for (const { start, end, key } of pricesIn(body).toReversed()) {
    if (own.has(key)) {
      rest = `${rest.slice(0, start)} ${rest.slice(end)}`;
    }
  }
  return rest;
};

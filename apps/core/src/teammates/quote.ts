import { isTelling } from "@grasp-os/brain/words";
import { sentLine } from "@grasp-os/shared/pasted-mail";
import type { Card } from "@grasp-os/shared/teammates";
import { teammateText } from "@grasp-os/shared/teammates";
import { parse as parseCsv } from "csv-parse/sync";
import { z } from "zod";

import type { Reference } from "./writing.ts";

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
/** All but the lek and the paʻanga: over a list, "ALL PRICES" and "TOP OFFERS" are words. */
const currencies = new Set(
  [...common, ...Intl.supportedValuesOf("currency")].filter(
    (code) => code !== "ALL" && code !== "TOP"
  )
);
/** Signs made of letters. The others are a size, a type or a word sooner than a currency: "T-shirt L", "205/55 R16", "per KM", "lei". */
const lettered = new Set(["kr", "zł", "Kč", "Ft"]);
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
    if (sign !== undefined && (/\p{Sc}/u.test(sign) || lettered.has(sign))) {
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
/** What else is a piece behind "per" or a slash. By itself "PC" is a product. */
const alsoPieces = new Set(
  "ea,pc,pce,pces,item,article,st,stck,eenheid,einheit,me,artikel,ud,uds,pza,pzas,articulo".split(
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

const priceWords =
  "price,prices,pricing,prijs,prijzen,preis,preise,prix,precio,precios".split(
    ","
  );
/** What a subject says besides the product: that it is a mail, and about a price. */
const subjectWords = new Set([
  ...priceWords,
  ..."fwd,offerte,offerteaanvraag,aanvraag,prijsopgave,graag,voor,quote,quotation,request,for,please,angebot,anfrage,angebotsanfrage,preisanfrage,bitte,fur,devis,demande,pour,presupuesto,solicitud,para,cotizacion".split(
    ","
  ),
]);
/** How a heading says whether VAT is in its prices. */
const taxSaid =
  "btw,vat,mwst,ust,tva,iva,ht,ttc,ex,excl,incl,exkl,inkl,zzgl,excluding,including,included,exclusive,inclusive,exclusief,inclusief,inbegrepen,enthalten,incluido,compris,no,not,niet,geen,nicht,non,without,zonder,ohne,sin,hors".split(
    ","
  );
/** What a piece is sold for, as a heading calls it. */
const soldFor = new Set([
  ...priceWords,
  ..."stukprijs,stukprijzen,stuksprijs,stuksprijzen,eenheidsprijs,eenheidsprijzen,verkoopprijs,verkoopprijzen,verkoop,stuckpreis,stuckpreise,einzelpreis,einzelpreise,einheitspreis,einheitspreise,verkaufspreis,verkaufspreise,verkauf,unitaire,unitaires,unitario,unitarios,vente,venta,selling,sale,sales,rate,tarief,tarieven,tarif,tarife,tarifs,tarifa,tarifas,amount,bedrag,betrag,montant,importe".split(
    ","
  ),
]);
/** What a heading can say and mean no more than that such a price stands below it, with VAT or without. */
const plainHeading = new Set([...soldFor, ...taxSaid, "de"]);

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

/** A lone separator with three digits behind it: "3,490" is a thousands group or a decimal fraction. */
const twoWays = /^\d+(?<mark>[.,])\d{3}$/u;
/** An amount in minor units, or null when it can be read in two ways: `thousands` is the separator its list surely groups them with. */
const money = (value: string, currency: string, thousands?: string | null) => {
  const mark = twoWays.exec(value)?.groups?.mark;
  if (
    mark !== undefined &&
    (mark !== thousands || !/^[1-9]\d{0,2}\D/u.test(value))
  ) {
    return null;
  }
  let bare = mark === undefined ? value : value.replace(mark, "");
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
  if (mark !== undefined && digits === 3) {
    return null;
  }
  const [whole, fraction = ""] = bare.split(/[.,]/u);
  const minor = Number(whole + fraction.padEnd(digits, "0"));
  return fraction.length <= digits && Number.isSafeInteger(minor)
    ? { minor, scale: 10 ** digits }
    : null;
};

/** The codes that are no word besides, as "top" and "cad" are: they count in small letters too. */
const plainCode = /^(?:eur|usd|gbp|chf)$/iu;
interface Mark {
  index: number;
  end: number;
  /** The currencies it can stand for. */
  fits: ReadonlySet<string>;
}
/** The currencies a text names. */
const marksIn = (text: string): Mark[] =>
  [...text.matchAll(/R\$|\p{Sc}|\p{L}+/gu)].flatMap(({ 0: word, index }) => {
    const end = index + word.length;
    const fits = signs.get(word) ?? namedCurrencies.get(folded(word));
    if (fits) {
      return [{ index, end, fits }];
    }
    // "TOP" and "CUP" are currencies too: a code counts by a number of its own cell, or alone in it.
    // Only the end of what stands before it is read: a text can name thousands.
    const code = plainCode.test(word) ? word.toUpperCase() : word;
    const before = text.slice(0, index);
    const cell = before.trimEnd();
    const after = text.slice(end);
    return currencies.has(code) &&
      (/\d[^\p{L}\p{N}]{0,2}$/u.test(before.slice(-3)) ||
        /^[^\p{L}\p{N};|\t]{0,4}\d/u.test(after) ||
        ((/^[;,|("]?$/u.test(cell.slice(-1)) ||
          before.slice(cell.length).includes("\t")) &&
          /^\s*(?:$|[;,|\t)"])/u.test(after)))
      ? [{ index, end, fits: new Set([code]) }]
      : [];
  });
/** The currencies all of `marks` can stand for, the likeliest first. */
const currenciesOf = ([first, ...more]: Pick<Mark, "fits">[]): string[] =>
  first === undefined
    ? []
    : [...first.fits].filter((currency) =>
        more.every(({ fits }) => fits.has(currency))
      );

const isCurrency = (word: string) =>
  currencies.has(word.toUpperCase()) || namedCurrencies.has(word);

/** The amounts `text` names with a currency beside them, each the same however it is laid out. */
const pricesIn = (text: string) => {
  const marks = marksIn(text);
  const endsAt = new Map(marks.map((mark) => [mark.end, mark]));
  const startsAt = new Map(marks.map((mark) => [mark.index, mark]));
  return numbersOf(text).flatMap(({ value, index }) => {
    const end = index + value.length;
    const before = /[^\S\n]$/u.test(text.slice(index - 1, index)) ? 1 : 0;
    const after = /^(?:,-)?[^\S\n]?/u.exec(text.slice(end, end + 3))?.[0] ?? "";
    const mark = endsAt.get(index - before) ?? startsAt.get(end + after.length);
    const [currency] = mark ? currenciesOf([mark]) : [];
    if (mark === undefined || currency === undefined) {
      return [];
    }
    const start = Math.min(index, mark.index);
    const stop = Math.max(end, mark.end);
    return [
      {
        start,
        end: stop,
        shown: text.slice(start, stop),
        value,
        fits: mark.fits,
        key: `${currency} ${money(value, currency)?.minor ?? value}`,
      },
    ];
  });
};

type Tax = "excl" | "incl";
/** "Not", and what stands between it and "including". */
const taxNot = String.raw`(?<!\p{L})(?:do(?:es)?n['’]t|isn['’]t|aren['’]t|not|no|niet|geen|nicht|keine|non)\s+`;
const taxName = String.raw`(?:(?<!\d)\d+(?:[.,]\d+)?\s?%\s*)?(?:btw|vat|mwst|ust|tva|iva)(?!\p{L})`;
const including = String.raw`in[ck]l\p{L}*\.?(?:\s+of)?`;
/** "VAT included", said behind it. */
const taxIncluded = String.raw`(?<!\p{L})${taxName}\.?\s+(?:in[ck]l|inbegr|compris|enthalten)`;
const taxForms: [Tax, RegExp][] = (
  [
    [
      "excl",
      String.raw`(?<!\p{L})(?:ex(?:[ck]l\p{L}*)?|zzgl|zuz\p{L}*|hors|sin|ohne|zonder|without|plus)\.?(?:\s+of)?\s*${taxName}|(?<!\p{L})${taxName}\.?\s+(?:ex[ck]l|(?:no|not|non|nicht|niet)\s+(?:in|comp|enth))`,
    ],
    // A product can be called "HT" too: it counts behind a price or a word for one, or alone.
    [
      "excl",
      String.raw`(?:(?:\d|\p{Sc}|EUR|euros?)\s?\(?|(?<!\p{L})(?:prix|tarif|montant|P\.?U(?!\p{L}))[^;|\t]{0,40}(?<!\p{L}))H\.?T(?![\p{L}\p{N}-])|(?:^|[;,|\t(])\s?H\.?T\.?\s?(?:$|[;,|\t)])`,
    ],
    [
      "excl",
      String.raw`${taxNot}(?:${including}\s*${taxName}|TTC(?!\p{L})|${taxIncluded})`,
    ],
    [
      "incl",
      String.raw`(?<!${taxNot})(?:(?<!\p{L})(?:${including}|mit|met|con|with|avec)\s*${taxName}|${taxIncluded})`,
    ],
    ["incl", String.raw`(?<!${taxNot})(?<!\p{L})TTC(?!\p{L})`],
  ] as const
).map(([tax, form]) => [tax, new RegExp(form, "iu")]);
/** Whether `text` says that a price is without VAT, or with it. */
const taxesIn = (text: string): Tax[] =>
  taxForms.flatMap(([tax, form]) => (form.test(text) ? [tax] : []));
const aboutPrice =
  "pri[jcx]|prei[sz]|preci|tari|bedrag|betr[aä]g|amount|montant|importe";
const anyPrice = new RegExp(aboutPrice, "iu");
/** What says that a line is about every price: "All", "Verkoopprijzen", but not "Montageprijzen" or "Price". */
const everyPrice =
  /(?<!\p{L})(?:all[es]?|tou[st]|toutes|tod[oa]s|(?:verkoop)?prijzen|prices|(?:verkaufs)?preise|prix|precios|tarieven|tarife|tarifs|tarifas)(?!\p{L})/iu;
/** And about a price at all. */
const somePrice = new RegExp(
  String.raw`(?<!\p{L})(?:verkoop|verkaufs)?(?:${aboutPrice})`,
  "iu"
);
/** A line of its own up to where it says VAT, or "": "Assembly on request, incl. VAT" says it of that alone. */
const notedIn = (line: string): string => {
  const ends = taxForms.map(([, form]) => {
    const { 0: said = "", index = 0 } = form.exec(line) ?? {};
    const end = index + said.length;
    const before = line.slice(0, end);
    return said !== "" &&
      (!/\p{L}/u.test(line.slice(0, index)) ||
        everyPrice.test(before) ||
        somePrice.test(before))
      ? end
      : 0;
  });
  return line.slice(0, Math.max(...ends));
};
/** As much of one as is told with a price: a paragraph that comes to VAT late is no note. */
const noteMost = 200;

/** What a company pays itself, which no customer is told. */
const buying =
  /(?<!\p{L})(?:inkoop|kostprijs|purchas|buying|cost\s?price|einkauf|H?EK(?:-?preis)?(?![\p{L}\p{N}-])|selbstkosten|(?:prix\s)?d['’]achat|(?:precio\s(?:de\s)?)?(?:compra|coste)(?!\p{L}))/iu;
/** A price for a box or a pack, over a column: "Doosprijs", "Price (box)". */
const packed =
  /(?<!\p{L})(?:box(?:es)?(?!\p{L})|doos|dozen(?!\p{L})|karton|carton|caja|boîte|pack(?!\p{L})|pak(?!\p{L})|pallet|palette)/iu;

/** A name, all the words of it: of "Voorbeeld Kantoor BV", "Kantoor" alone is nobody's. */
const fullName = String.raw`(?<!\p{L})\p{Lu}[\p{L}\p{M}\d&'’.-]{0,40}(?:\s+(?:&\s+)?\p{Lu}[\p{L}\p{M}\d&'’.-]{0,40}){0,5}`;
const formOf = (forms: string) =>
  String.raw`,?\s+(?:${forms})(?![\p{L}\p{N}-])\.?`;
const legalForm = formOf(
  String.raw`B\.?V|N\.?V|V\.?O\.?F|GmbH|OHG|GbR|S\.?A\.?R\.?L|S\.A(?:\.S)?|SAS|S\.L(?:\.U)?|SLU|Ltd|LLC|LLP|Inc|Corp`
);
/** One that ends the name of a product as well: "Oak Desk SL". */
const looseForm = formOf("AG|UG|SA|SL|PLC");
const legalForms = new RegExp(`${legalForm}|${looseForm}`, "gu");
const forWhom = String.raw`(?:^(?:For|Voor|Para|Pour|Für)|(?<!\p{L})(?:for|voor|para|pour|für))\s+(?:(?:the|de|het|die|das|den|la|le|el)\s+)?`;
/** A company, by its legal form: "Desk (Voorbeeld BV)". */
const company = new RegExp(
  String.raw`(?<name>${fullName}${legalForm})|(?:[(\[,:–—-]\s?|${forWhom})(?<name>${fullName}${looseForm})`,
  "gu"
);
/** Whom or what a product is for, where that has a name: "Desk for Voorbeeld", but "Desk for Kids" too. */
const meantFor = new RegExp(`${forWhom}(?<name>${fullName})`, "gu");
/** What stands over a column of customers, by name or by number. */
const customers =
  /^(?:customer|client|klant|afnemer|debit(?:eu|o)r|relatie|opdrachtgever|kund(?:e|en|in)|auftraggeber|cliente)(?:s|en)?[\s-]?(?:name|naam|nr|no|nummer|number|id|code)?\.?$/iu;

interface Row {
  file: number;
  text: string;
  /** Where it stands in its file, where its headings begin, and where those of the lists above it do. */
  at: number;
  from: number;
  since: number;
  cells: string[];
  words: string[];
  /** What the title over it says that all below it is: "bikes". */
  kinds: string[];
  /** What the file's own currency can be, for a row that names none. */
  currencies: string[];
  /** What its file surely groups thousands with for a currency, if anything. */
  thousands: (currency: string) => string | null;
  /** The lines of its file that say VAT for all of it, and its headings. */
  notes: string[];
  headings: Pick<Row, "at" | "cells">[];
  /** Its other lines without a price: they may be headings all the same. */
  unsure: Pick<Row, "at" | "cells">[];
}
const cellsOf = (type: string, row: string): string[] => {
  if (row.includes("|")) {
    // An empty cell keeps its place: the column says what a price is.
    return plain(row)
      .replaceAll(/^\||\|$/gu, "")
      .split("|")
      .map(plain);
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
/** What says nothing by itself: a rate of VAT, the "p/" of "p/pc" and the "in" of "in EUR". */
const joining = new RegExp(
  String.raw`\d+(?:[.,]\d+)?\s?%|(?<!\p{L})(?:p(?=\s?\/)|in(?=\s\(?(?:\p{Sc}|euros?|${common.join("|")})))`,
  "giu"
);
/** The words and numbers of `text`. */
const allOf = (text: string) =>
  (text.replaceAll(joining, " ").match(/\p{L}[\p{L}\p{M}]*|\d+/gu) ?? []).map(
    folded
  );
/** Whether `text` says more than `item` and what any price has about it. A number or a short word counts: it can be a pack, a unit or what the shop pays itself. */
const saysMore = (text: string, item = "") => {
  const own = new Set(allOf(item));
  return allOf(text).some(
    (word) =>
      !(
        own.has(word) ||
        plainHeading.has(word) ||
        pieces.has(word) ||
        alsoPieces.has(word) ||
        common.includes(word.toUpperCase()) ||
        namedCurrencies.has(word)
      )
  );
};
/** What a heading has a number for: how many its prices are for, or the VAT. */
const ofHeading =
  /(?:(?<!\p{L})(?:per|pro|par|por|je)\s+|\/\s?)\d+(?:[., ]\d{3})*(?!\d)|(?<!\d)\d+(?:[.,]\d+)?\s?%/giu;
const isAboutPrice = (text: string) => anyPrice.test(text) || buying.test(text);
/** The currencies a line names, each code in it wherever it stands: "Pris SEK" and "Net CAD", but "CUP SIZE" too. */
const anyMarks = (line: string) =>
  // As long as it was, so that each mark still stands where it stood.
  marksIn(
    line.replaceAll(/[^\p{L}\p{N}\p{Sc}]+/gu, ({ length }) =>
      ",".repeat(length)
    )
  );
/** Those a heading or a title names for sure: "Net EUR", "(CAD)" and "Prices 2026 in SEK", not "ALL PRICES", "CAD DRAWINGS" or "Price list TOP". */
const sureMarks = (line: string) =>
  line.split(/[;,|\t]/u).flatMap((cell) => {
    const sure = new Set(marksIn(cell).map(({ index }) => index));
    return anyMarks(cell).filter(({ index, end }) => {
      if (sure.has(index) || plainCode.test(cell.slice(index, end))) {
        return true;
      }
      // Only what stands right before it is read: a text can name thousands.
      const { word = "" } =
        /(?<word>\p{L}+)[^\p{L}]*(?:(?<!\p{L})(?:in|en)\s+)?$/iu.exec(
          cell.slice(Math.max(0, index - 40), index)
        )?.groups ?? {};
      return anyPrice.test(word) && !/li(?:js|s)te?$/iu.test(word);
    });
  });
/** A year a price list can be of, also at the end of a sentence: 1995, 2050 and "2026,-" are prices. */
const aYear = /(?<![\d.,])20[123]\d(?!\d|[.,]\S)/gu;
/** `cell` without a year: "Price 2026 EUR" and "2026 Purchase", but "from 2025 EUR" and "2025 incl. VAT" are prices. */
const withoutYear = (cell: string) =>
  cell.replaceAll(aYear, (year, at: number) => {
    // Only what stands near it is read: a text can name thousands.
    const before = cell.slice(Math.max(0, at - 40), at);
    const beside = /[\p{L}\p{Sc}]/u.test(before)
      ? before
      : cell.slice(at, at + 40);
    return isAboutPrice(beside) ? " " : year;
  });
/** "1-1-2026", "1 januari 2026", "1 de enero de 2026", not "45 EUR 10 pieces". */
const aDate =
  /(?<![\d.,])(?:\d{1,4}(?<mark>[-./])\d{1,2}\k<mark>\d{2,4}|\d{1,2}(?:\.|er)?\s(?:de\s)?\p{L}{3,10}\.?\s(?:de\s)?(?:19|20)\d\d)(?!\d|[.,]\S)/gu;
const undated = (text: string) =>
  plain(text.replaceAll(aDate, " ").replaceAll(aYear, " "));
/** Whether a cell has a number of its own, or a price: "4101", "EUR 12.50 each", not "Price 2026 per 100 EUR". */
const isValue = (cell: string) => {
  const own = withoutYear(cell.replaceAll(ofHeading, " "));
  return (
    /^\P{L}*\d/u.test(own) ||
    /\d[.,]\d\d(?!\d)/u.test(own) ||
    pricesIn(own).length > 0
  );
};
/** The line below a table's headings: "| --- | --- |". */
const isRule = (line: string) =>
  line.includes("|") && line.includes("---") && /^[\s|:-]+$/u.test(line);
const filled = (cells: string[]) => cells.filter(Boolean).length;
const isTable = ({ cells }: Pick<Row, "cells">) => filled(cells) > 1;
/** Whether a line has headings, but no number: what stands in the first column alone is a title. */
const isHeading = (cells: string[]) =>
  cells.slice(1).some(Boolean) && !cells.some(isValue);
/** The same where nothing else says so: any year in it is one, as in "Customer; Dealer 2026 EUR". */
const mayBeHeading = (cells: string[]) =>
  isHeading(cells.map((cell) => plain(cell.replaceAll(aYear, " "))));
/** In the place of a price: "on request", "in overleg", "€ -", "dagprijs", "tegen kostprijs". */
const noPrice =
  /(?<!\p{L})(?:aanvraag|anfrage|request|demande|consultar|solicitud|petici[oó]n|overleg|vereinbarung|absprache|be\sagreed|by\sarrangement|convenir|dagprijs|tagespreis)(?!\p{L})|[-–—]$|^(?:tegen|at|zum|au|al)\s/iu;
/** What a heading says its prices are for: "per 100", "p/m", "p.st.". */
const perWhat =
  /(?:(?<!\p{L})(?:per|pro|par|por|je)\s+|(?<!\p{L})p\.\s?|(?:(?<!\p{L})p\s?)?\/\s?)(?:\d[\d., ]*)?[\p{L}\d²³]*/giu;
/** What else a price is called: "Netto", "Dealer", "VK", "Adviesprijs", "PU" as in "P.U. HT". */
const calledPrice =
  /^(?:(?:nett?o?|brutt?o?|gross|dealer|reseller|retail|wholesale|advies)(?:prijs|prijzen|preise?|price)?|vk|uvp|rrp|msrp|pvp|pu)$/u;
/** One for something else than the product as well: "Uurtarief", "Montageprijs", "Meerprijs". */
const anyCalledPrice = /(?:prijs|prijzen|preise?|price|tarief|tarif)$/u;
const isPriceWord = (word: string) =>
  soldFor.has(word) || calledPrice.test(word);
/** Whether a heading is the name of a price: "Price 2026 per 100", "EUR", "Dealer", not "Assembly" or "Price list". */
const isPriceName = (heading: string): boolean => {
  const cell = heading.replace(/(?<!\p{L})P\.\s?U\.?(?!\p{L})/u, "PU");
  if (noPrice.test(cell)) {
    return false;
  }
  let said = cell.replaceAll(perWhat, " ").replaceAll(aYear, " ");
  for (const form of [packed, ...taxForms.map(([, each]) => each)]) {
    said = said.replace(form, " ");
  }
  // Of the whole cell: of "Prix HT", what says VAT is all of it.
  const names = allOf(cell).filter(
    (word) => isPriceWord(word) || anyCalledPrice.test(word)
  );
  return (
    anyMarks(cell).length > 0 ||
    buying.test(cell) ||
    (names.length > 0 && !saysMore(said, names.join(" ")))
  );
};
/** The same of one that hardly a row has in the place of its price, as it can have "EUR", "uurtarief" or "per uur". */
const isClearPriceName = (cell: string) => {
  const words = allOf(cell.replaceAll(aYear, " "));
  return (
    words.some(isPriceWord) &&
    words.every(
      (word) =>
        isPriceWord(word) ||
        plainHeading.has(word) ||
        pieces.has(word) ||
        isCurrency(word)
    )
  );
};
/** What stands over a column of products, or of their codes: each word of "Naam van het artikel", "Artikelomschrijving", "Désignation". */
const calledProduct =
  /^(?:(?:produ(?:ct|kt|cto|it)|artikel|article|articulo|item)(?:s|e|en)?(?:naam|name|nummer|nr|code|omschrijving|beschrijving|bezeichnung|beschreibung)?|naam|name|nom|nombre|omschrijving|beschrijving|benaming|description|descripcion|designation|libelle|bezeichnung|beschreibung|modell?|modele|modelo|type|typ|tipo|code|codigo|sku|ean|ref|referen(?:ce|tie|z|cia)|(?:art)?nr)$/u;
/** Of those, what a number is a code under, not how many there are, as under "Items", or what it is like, as under "Type". */
const calledCode =
  /^(?:produ(?:ct|kt|cto|it)|artikel|article|articulo|item|.*(?:nummer|nr|code|codigo)|sku|ean|ref|referen(?:ce|tie|z|cia))$/u;
/** What can stand before them: "Our products", "Onze artikelen", "N° article", "Art. nr." */
const beforeProduct =
  /^(?:the|our|het|de|den|onze|unsere|le|la|les|l|nos|el|los|las|nuestros|n|nº|art)$/u;
/** And between them: "Name of the product", "Item No." */
const betweenProducts = /^(?:of|van|von|vom|des|du|del|no)$/u;
const isProductName = (cell: string): boolean => {
  const words = allOf(cell.replaceAll(aYear, " "));
  const first = words.findIndex((word) => calledProduct.test(word));
  return (
    first !== -1 &&
    // "By name", "Geen code" and "Pro Artikel" are said of a product.
    words.every(
      (word, at) =>
        calledProduct.test(word) ||
        beforeProduct.test(word) ||
        (at > first && betweenProducts.test(word))
    ) &&
    // "Type A" is one itself.
    !/(?<!\p{L})\p{Lu}$/u.test(plain(cell))
  );
};
const isCodeName = (cell: string) =>
  isProductName(cell) &&
  allOf(cell).every(
    (word) => !calledProduct.test(word) || calledCode.test(word)
  );
interface Line extends Pick<Row, "at" | "from" | "since" | "cells"> {
  line: string;
  /** Whether it stands over what is below it: a row without a price, such as "Assembly; incl. VAT", says that of itself. */
  isHead: boolean;
  /** Whether it has a number that may be a price, and so is a row. */
  isRow: boolean;
  /** Whether it stands above the rows of its file, or below them. */
  isOutside: boolean;
}
interface Table extends Pick<Row, "from" | "since"> {
  /** The headings that say where its products stand: in those columns, and whether they name them. */
  first: string[];
  products: ReadonlySet<number>;
  isNamed: boolean;
  /** Whether no more headings are to come: they name a price beside something else, or it has rows. */
  isSettled: boolean;
  hasRows: boolean;
}
const tableAt = (from: number, since = from): Table => ({
  from,
  since,
  first: [],
  products: new Set(),
  isNamed: false,
  isSettled: false,
  hasRows: false,
});
interface Told {
  cells: string[];
  /** Whether nothing stands right above it, or a title. */
  isApart: boolean;
  /** Whether it names a price, and so that no row says it. */
  hasPrice: boolean;
  isClear: boolean;
  /** The columns it names as those of products or of customers. */
  names: number[];
}
/** Whether a line has no product, in a table whose headings say where those stand. */
const isWithoutProduct = ({ cells }: Told, { products }: Table): boolean =>
  products.size > 0 &&
  !cells.some((cell, column) => cell !== "" && products.has(column));
/** Whether a line names the products of a table where those stand, not one of them: "Engraving; Name". */
const isNamedIn = ({ names }: Told, { isNamed, products }: Table): boolean =>
  names.some((column) => !isNamed || products.has(column));
/**
 * Whether a line has the headings of another table, below the rows of this
 * one: it names a price and its products, or these as the one above did, or
 * one of the two where it stands apart. Those above it count no more, but are
 * told (`Row.since`), as it may be a row without a price all the same.
 */
const isNext = (told: Told, table: Table) =>
  table.hasRows &&
  ((told.hasPrice && isNamedIn(told, table)) ||
    (mayBeHeading(told.cells) &&
      told.cells.some(
        (cell, column) =>
          cell !== "" &&
          table.products.has(column) &&
          cell === table.first[column]
      )) ||
    (told.isApart &&
      (told.isClear || told.names.length > 0) &&
      !told.cells.some((cell) => noPrice.test(cell))));
/**
 * Whether they are headings of this one. Among its rows nothing shows that:
 * "Service; Advice; incl. VAT" is a row without a price, and what it says is
 * only told (`Row.unsure`), unless it names a price and stands apart.
 */
const isHeadIn = (told: Told, table: Table) =>
  table.hasRows
    ? told.hasPrice && told.isApart
    : isNamedIn(told, table) ||
      (told.hasPrice && !table.isSettled) ||
      (mayBeHeading(told.cells) &&
        (table.products.size === 0 || isWithoutProduct(told, table)));
/** `table` with the headings `cells`. */
const withHeads = (
  before: Table,
  { cells, hasPrice, isClear, names }: Told
): Table => {
  const isSettled =
    before.isSettled ||
    (hasPrice && names.length > 0) ||
    (isClear && cells[0] !== "");
  const table = { ...before, isSettled };
  const named = [...cells.keys()].filter((at) =>
    isProductName(cells[at] ?? "")
  );
  if (table.products.size > 0 && (table.isNamed || named.length === 0)) {
    return table;
  }
  // Without a name for them, its products are below the first that is no price and no customer.
  const at = cells.findIndex(
    (cell) => cell !== "" && !isPriceName(cell) && !customers.test(cell)
  );
  return {
    ...table,
    first: cells,
    isNamed: named.length > 0,
    products: new Set(named.length > 0 ? named : [Math.max(0, at)]),
  };
};
/** The lines of a file, each once in its table. A table begins at the headings above a rule too. */
const linesOf = (type: string, text: string) => {
  const all = text
    .replace(/^\uFEFF/u, "")
    .split("\n")
    .map((line) => ({ line, cells: cellsOf(type, line) }));
  // A line with a number that is no date is a row, and a price can stand in the column of one.
  const values = all.map(({ cells }) =>
    cells.map((cell) => isValue(undated(cell)))
  );
  const isRow = values.map((each) => each.includes(true));
  const firstRow = isRow.indexOf(true);
  const lastRow = isRow.lastIndexOf(true);
  const valued = new Set(
    values.flatMap((each) =>
      each.flatMap((isOne, column) => (isOne ? [column] : []))
    )
  );
  const told = new Set<string>();
  const lines: Line[] = [];
  let table = tableAt(0);
  for (const [at, { line, cells }] of all.entries()) {
    if (isRule(line)) {
      continue;
    }
    // What the first column says is a product's name, unless it names the
    // column, and so may any other that no price stands in: "Advice", "EUR".
    const others = isHeading(cells)
      ? cells.filter((_, column) => column > 0 && valued.has(column))
      : [];
    const each: Told = {
      cells,
      isApart: !isTable(all[at - 1] ?? { cells: [] }),
      hasPrice: others.some(isPriceName),
      isClear: others.some(isClearPriceName),
      names: mayBeHeading(cells)
        ? cells.flatMap((cell, column) =>
            customers.test(cell) || isProductName(cell) ? [column] : []
          )
        : [],
    };
    if (isRule(all[at + 1]?.line ?? "")) {
      table = tableAt(at);
    } else if (isNext(each, table)) {
      table = tableAt(at, table.since);
    }
    const isHead = isHeadIn(each, table);
    table = isHead ? withHeads(table, each) : table;
    if (!isHead && isRow[at] === true) {
      table = { ...table, hasRows: true, isSettled: true };
    }
    const { from, since } = table;
    const one = `${from} ${line}`;
    if (!told.has(one)) {
      told.add(one);
      const isOutside = at < firstRow || at > lastRow;
      const own = { isHead, isRow: !isHead && isRow[at] === true, isOutside };
      lines.push({ at, from, since, line, cells, ...own });
    }
  }
  return lines;
};
/**
 * What the prices of a table are in. "Price EUR" above it goes for each of its
 * rows, whatever a product is called, unless something else in its headings, a
 * title or a line between its rows says otherwise. Where its headings name none
 * for sure, all the file says has to agree.
 */
const currenciesIn = (lines: Line[]) => {
  const lastRow = new Map(
    lines.filter(({ isRow }) => isRow).map(({ from, at }) => [from, at])
  );
  const named = lines.flatMap(
    ({ line, cells, at, from, isHead, isRow, isOutside }) => {
      const sure = isRow ? [] : sureMarks(line);
      // "CAD drawings 2026" says nothing of a price, "EUR excl. 21% VAT, net CAD" does.
      const isSaid = isHead || sure.length > 0 || !/\d/u.test(line);
      const said = isSaid ? anyMarks(line) : [];
      const marks = isRow ? marksIn(cells.join(" ; ")) : said;
      const isOver = !(isRow || isOutside) && at < (lastRow.get(from) ?? at);
      const each = { from, isHead, isOver: isHead || isOver, sure };
      return marks.length > 0
        ? [{ ...each, isOutside, fits: new Set(currenciesOf(marks)) }]
        : [];
    }
  );
  const all = currenciesOf(named);
  const titles = named.flatMap(({ isHead, isOutside, sure }) =>
    isOutside && !isHead ? sure : []
  );
  const around =
    titles.length > 0 ? [{ fits: new Set(currenciesOf(titles)) }] : [];
  const byTable = new Map(
    [...Map.groupBy(named, ({ from }) => from)].flatMap(([from, own]) => {
      const over = own.filter(({ isOver }) => isOver);
      const found = currenciesOf([...over, ...around]);
      const isSure = over.some(({ isHead, sure }) => isHead && sure.length > 0);
      // A "$" alone is several, and the rest of the file may say which.
      return isSure && found.length < 2 ? [[from, found] as const] : [];
    })
  );
  return (from: number) => byTable.get(from) ?? all;
};
const resolveFits = (
  fits: ReadonlySet<string>,
  tableCurrencies: string[]
): ReadonlySet<string> =>
  tableCurrencies.length === 1 &&
  tableCurrencies[0] !== undefined &&
  fits.has(tableCurrencies[0])
    ? new Set([tableCurrencies[0]])
    : fits;
const thousandsMarkOf = (amounts: string[]): string | null => {
  const marks = new Set(
    amounts.flatMap((value) => twoWays.exec(value)?.groups?.mark ?? [])
  );
  const [mark, ...more] = marks;
  if (mark === undefined || more.length > 0) {
    return null;
  }
  const other = mark === "," ? "." : ",";
  const isDecimal = amounts.some((value) => {
    if (value.startsWith(`0${mark}`)) {
      return true;
    }
    if (!value.includes(mark)) {
      return false;
    }
    if (
      value.includes(other) &&
      value.lastIndexOf(mark) > value.lastIndexOf(other)
    ) {
      return true;
    }
    const firstSep = value.search(/[.,]/u);
    if (firstSep >= 4 && value[firstSep] === mark) {
      return true;
    }
    const tail = value.search(/(?:\d{1,2}|\d{4,})$/u);
    return tail > 0 && value[tail - 1] === mark;
  });
  const isRound = amounts.every(
    (value) => !twoWays.test(value) || value.endsWith("0")
  );
  const isShown = amounts.some(
    (value) => (isRound && /^\d+$/u.test(value)) || /[.,]\d\d$/u.test(value)
  );
  return isShown && !isDecimal ? mark : null;
};
const inlinePriceColsOf = (lines: Line[]) => {
  const byTable = new Map<number, Set<number>>();
  for (const { from, cells, isRow } of lines) {
    if (!isRow || cells.length <= 1) {
      continue;
    }
    for (const [col, cell] of cells.entries()) {
      if (pricesIn(cell).length > 0) {
        const cols = byTable.get(from) ?? new Set<number>();
        cols.add(col);
        byTable.set(from, cols);
      }
    }
  }
  return byTable;
};
const cellCurrenciesOf = (
  colHeads: string[],
  rowCurrencies: string[],
  tableCurrencies: string[]
) => {
  const colMarks = colHeads.flatMap(anyMarks);
  if (colMarks.length > 0) {
    return currenciesOf(colMarks);
  }
  if (rowCurrencies.length > 0) {
    return rowCurrencies;
  }
  return tableCurrencies;
};
const rowPriceEntriesOf = (
  { cells }: Line,
  tableHeads: Line[],
  tableCurrencies: string[],
  inlineCols: ReadonlySet<number> | undefined
) => {
  const entries: { value: string; fits: ReadonlySet<string> }[] = [];
  const rowCurrencies = currenciesOf(
    cells.flatMap((cell) => (/\d/u.test(cell) ? [] : marksIn(cell)))
  );
  const numericCells = cells.filter((cell) => /\d/u.test(cell)).length;
  for (const [col, cell] of cells.entries()) {
    const inline = pricesIn(cell);
    if (inline.length > 0) {
      for (const { value, fits } of inline) {
        entries.push({ value, fits: resolveFits(fits, tableCurrencies) });
      }
      continue;
    }
    if (!/^\d+(?:[.,]\d+)*$/u.test(cell)) {
      continue;
    }
    const colHeads = tableHeads.flatMap(({ cells: { [col]: head = "" } }) =>
      head === "" ? [] : [head]
    );
    const isPriceColumn =
      tableHeads.length > 0
        ? colHeads.some(isPriceName)
        : (rowCurrencies.length === 1 && numericCells === 1) ||
          (inlineCols?.has(col) ?? false);
    if (!isPriceColumn) {
      continue;
    }
    const cellCurrencies = cellCurrenciesOf(
      colHeads,
      rowCurrencies,
      tableCurrencies
    );
    if (cellCurrencies.length > 0) {
      entries.push({ value: cell, fits: new Set(cellCurrencies) });
    }
  }
  return entries;
};
const priceEntriesOf = (
  lines: Line[],
  currenciesAt: (from: number) => string[],
  headings: Line[]
) => {
  const inlinePriceCols = inlinePriceColsOf(lines);
  const entries: { value: string; fits: ReadonlySet<string> }[] = [];
  for (const row of lines) {
    if (!row.isRow) {
      continue;
    }
    const tableCurrencies = currenciesAt(row.from);
    if (row.cells.length === 1) {
      for (const { value, fits } of pricesIn(row.line)) {
        entries.push({ value, fits: resolveFits(fits, tableCurrencies) });
      }
      continue;
    }
    const tableHeads = headings.filter(
      (heading) => heading.from === row.from && heading.at < row.at
    );
    entries.push(
      ...rowPriceEntriesOf(
        row,
        tableHeads,
        tableCurrencies,
        inlinePriceCols.get(row.from)
      )
    );
  }
  return entries;
};
/**
 * What the prices of a file group their thousands with for a given currency,
 * where prices in that currency show it.
 * "3,490 euros" is three thousand beside "129.00 euros", and beside a whole
 * "129 euros" as well: whoever writes a decimal's last zero writes "129,000".
 * "1,125 euros" there, or either beside "12,50", can be both, and is asked about.
 * Non-price columns (such as weights) and other currencies never count.
 */
const thousandsIn = (
  lines: Line[],
  currenciesAt: (from: number) => string[],
  headings: Line[]
): ((currency: string) => string | null) => {
  const entries = priceEntriesOf(lines, currenciesAt, headings);
  const cache = new Map<string, string | null>();
  const lookup = (currency: string): string | null => {
    const cached = cache.get(currency);
    if (cached !== undefined) {
      return cached;
    }
    const found = thousandsMarkOf(
      entries.filter(({ fits }) => fits.has(currency)).map(({ value }) => value)
    );
    cache.set(currency, found);
    return found;
  };
  return lookup;
};
/** What a title says besides what it is of: "Price list bikes 2027". */
const listWords = new Set(
  "list,lijst,liste,lista,listado,prijslijst,preisliste,catalogue,catalog,catalogus,katalog,catalogo".split(
    ","
  )
);
const negativeWord =
  /^(?:ex|excl\p{L}*|exkl\p{L}*|except\p{L}*|without|zonder|ohne|sin|hors|sans|sauf|salvo|uitgezonderd|behoudens|ausgenommen|no|not|niet|geen|nicht|kein\p{L}*|non|ningun\p{L}*)$/u;
/** The one kind of product a line says that all below it is, "" where it says more than that, or null where it says nothing of it. */
const kindIn = ({ line, cells, isHead }: Line): string | null => {
  const [first = "", ...others] = cells;
  if (isTable({ cells }) && !(isHead && others.some(isClearPriceName))) {
    // "Assembly; incl. VAT" is a product without a price, and no title.
    return "";
  }
  if (!isTable({ cells }) && /[.!?]\s*$/u.test(line)) {
    return "";
  }
  const said = undated(isTable({ cells }) ? first : line);
  let withoutTax = said;
  for (const [, form] of taxForms) {
    withoutTax = withoutTax.replaceAll(new RegExp(form.source, "giu"), " ");
  }
  // Reject negative headings before `wordsOf` discards short words like "no" or "ex".
  if (allOf(withoutTax).some((word) => negativeWord.test(word))) {
    return "";
  }
  const kinds = wordsOf(said).filter(
    (word) =>
      isTelling(word) &&
      !(
        plainHeading.has(word) ||
        listWords.has(word) ||
        calledProduct.test(word) ||
        isCurrency(word)
      )
  );
  const [kind, ...more] = kinds;
  if (kind === undefined) {
    return null;
  }
  return more.length === 0 &&
    !/\d/u.test(said) &&
    !cells.some((cell) => noPrice.test(cell))
    ? kind
    : "";
};
/** What each row is by the title it stands below: one over the whole list, or one marked as a title among its rows. Any other line there may be a product. */
const kindsIn = (lines: Line[]): Map<number, string[]> => {
  const kinds = new Map<number, string[]>();
  let kind = "";
  let hasRows = false;
  for (const line of lines) {
    if (line.isRow) {
      hasRows = true;
      kinds.set(line.at, kind === "" ? [] : [kind]);
    } else {
      const said = kindIn(line);
      if (line.line.startsWith("#")) {
        kind = said ?? "";
      } else if (hasRows && line.isHead) {
        kind = "";
      } else if (said !== null) {
        kind = hasRows ? "" : said;
      }
    }
  }
  return kinds;
};
/** The rows of a file that may hold a price: any with a number in a table, elsewhere those that say so. */
const rowsOf = ({ type, text }: Reference, file: number): Row[] => {
  const lines = linesOf(type, text);
  const currenciesAt = currenciesIn(lines);
  const kinds = kindsIn(lines);
  // "All prices excl. 21% VAT" goes for each row too, and "per 100" for its
  // column. "Incl. VAT" among the rows may go for the one above it alone.
  const notes = lines.flatMap((each) => {
    const all = plain(each.cells.join(" "));
    const note = isTable(each) ? "" : notedIn(all);
    return note !== "" &&
      note.length <= noteMost &&
      ((each.isOutside && each.cells[0] !== "") || everyPrice.test(note)) &&
      !/\d/u.test(undated(all).replaceAll(/(?<!\d)\d+(?:[.,]\d+)?\s?%/gu, ""))
      ? [note]
      : [];
  });
  const headings = lines.filter(({ isHead }) => isHead);
  const thousands = thousandsIn(lines, currenciesAt, headings);
  const unsure = lines.filter(
    ({ isHead, cells }) => !isHead && isHeading(cells)
  );
  return lines
    .filter(
      ({ line }) =>
        /\d/u.test(line) &&
        (type === "csv" ||
          line.includes("|") ||
          marksIn(line).length > 0 ||
          /\d[.,]\d\d(?!\d)/u.test(line))
    )
    .map(({ at, from, since, line, cells }) => ({
      file,
      text: plain(line),
      at,
      from,
      since,
      cells,
      words: wordsOf(cells.join(" ")),
      kinds: kinds.get(at) ?? [],
      currencies: currenciesAt(from),
      thousands,
      notes,
      headings,
      unsure,
    }));
};
/** What stands over a row in one of its columns, each once, in the headings of its table or in other `lines` of it. */
const over = (
  { at, from, headings }: Row,
  column: number,
  lines: Pick<Row, "at" | "cells">[] = headings
): string[] => [
  ...new Set(
    lines.flatMap(({ at: line, cells: { [column]: cell = "" } }) =>
      line >= from && line < at && cell !== "" ? [cell] : []
    )
  ),
];
const amountsOf = ({ cells }: Pick<Row, "cells">) =>
  cells.flatMap((cell, at) =>
    numbersOf(cell).map((number) => ({ ...number, cell, at }))
  );
type Amount = ReturnType<typeof amountsOf>[number];
/** Whether a number is the article's own: it stands below "Art. nr.", as a bare code without letters, units or decimals. */
const isArticle = ({ cell, at }: Amount, row: Row) =>
  /^\d+(?:[-./]\d+)*$/u.test(cell) &&
  !/^\d+\.\d+$/u.test(cell) &&
  over(row, at).some(isCodeName);

/** A row read as far as it reads in one way: what a question names it by, never what a quote is made from. */
const priced = (row: Row) => {
  const text = row.cells.join(" ; ");
  const marks = marksIn(text);
  const [currency] = marks.length > 0 ? currenciesOf(marks) : row.currencies;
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
      : money(amount.value, currency, row.thousands(currency));
  if (currency === undefined || amount === undefined || value === null) {
    return null;
  }
  const [first = amount] = marks;
  const start = Math.min(amount.index, first.index);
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
 * Whether a number is only what the row is filed under: the article's own,
 * the end of a word ("ST-100", but not "x4"), or in a cell of its own a long
 * number that every row has another of. A pack size is none of these, and is
 * asked about.
 */
const isCode = (number: Amount, row: Row, rows: Row[]) => {
  const { cell, at, index, value } = number;
  const before = /[^\s()]*$/u.exec(cell.slice(0, index))?.[0] ?? "";
  if (/^\p{L}/u.test(before) && !/^x$/iu.test(before)) {
    return true;
  }
  const column = rows.map(({ cells }) => cells[at] ?? "");
  return (
    isArticle(number, row) ||
    (cell === value &&
      column.length > 1 &&
      column.every((each) => /^\d{4,}$/u.test(each)) &&
      new Set(column).size === column.length)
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
  /** What stands over its price, or may, where that says more than that it is one. */
  beside: string[];
  /** Whether nothing there says that it is for something else than a piece. */
  isEach: boolean;
  /** Whom it is for, as the row names them. */
  customers: string[];
  tax: Tax | undefined;
  /** Whether what may stand over it as well says otherwise: then nothing is said of VAT. */
  isTaxDoubted: boolean;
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
/** The sizes `text` names: of "T-shirt L" and "Polo 2XL", not the "'s" of "foto's", units ("5 m", "per m"), abbreviations ("m.b.t.") or hyphenated codes ("L-200"). */
const sizesIn = (text: string) =>
  [
    ...text.matchAll(
      /(?<![\p{L}\p{N}'’\-/.])(?:(?:\dx|x{0,3})[sl]|m)(?![\p{L}\p{N}'’\-/]|\.\p{L})/giu
    ),
  ].flatMap(({ 0: word, index }) => {
    const before = text.slice(Math.max(0, index - 12), index);
    const single = word.length === 1;
    if (
      single &&
      (/(?:\d|(?<!\p{L})(?:per|pro|par|por))\s+$/iu.test(before) ||
        /^\.\s+\p{L}/u.test(text.slice(index + 1, index + 5)))
    ) {
      return [];
    }
    return [folded(word)];
  });
/** Whether a row is what `words` ask for: "Harbour Cargo bikes" is the Harbour Cargo below "Our bikes", but a "bike" alone is no row's name. */
const isFor = (row: Row, words: string[], alike: Alike) => {
  const own = words.filter(
    (word) => !row.kinds.some((kind) => same(word, kind))
  );
  return holds(row.words, own.length > 0 ? own : words, alike);
};
/** The one row that answers `words`, and its product's name, or why it isn't one. */
const rowFor = (
  line: QuoteLine,
  words: string[],
  rows: Row[]
): Doubt | { row: Row; item: string } => {
  const row = rows.find(({ text }) => text === plain(line.row ?? ""));
  const alike = !row || isFor(row, words, same) ? same : near;
  const named = new Set(line.others.map(plain));
  const sizes = [...new Set(sizesIn(line.asked))];
  const [size] = sizes;
  const hasSize = ({ text }: Row) =>
    size !== undefined && sizesIn(text).includes(size);
  /** Of a "T-shirt L" that is asked for, "T-shirt M" is no reading. */
  const isOtherSize = (other: Row) =>
    sizes.length === 1 &&
    row !== undefined &&
    hasSize(row) &&
    !hasSize(other) &&
    sizesIn(other.text).length > 0;
  const others = [
    ...new Map(
      rows
        .filter(
          (other) =>
            other.text !== row?.text &&
            (named.has(other.text) ||
              (isFor(other, words, alike) && !isOtherSize(other)))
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
    !plain(row.cells.join(" ")).includes(name.data) ||
    !isFor(row, words, near) ||
    !wordsOf(name.data).some((word) => words.some((each) => near(each, word)))
  ) {
    return { why: "missing", rows: [row] };
  }
  return others.length > 0
    ? { why: "several", rows: [row, ...others] }
    : { row, item: name.data };
};
/** What a slash in a heading says a price is for: "EUR / m", "p/m". None in "NL/BE", "2025/2026" and "c/u". */
const slashed =
  /(?<before>(?<!\p{L})\p{L}+|\p{Sc})[.)]{0,2}\s?\/\s?(?<unit>\p{L}+)/gu;
const ofPrice = new RegExp(
  String.raw`${aboutPrice}|^(?:\p{Sc}|p|rate|costs?|kosten|btw|vat|mwst|ust|tva|iva|ht|ttc)$`,
  "iu"
);
const isOfPrice = (word: string) =>
  isCurrency(folded(word)) || ofPrice.test(word);
/** What a price is for besides a piece, also where the model left it out: "per box", and "55/hour" behind the price itself. */
const unitsOf = (
  { per }: QuoteLine,
  { text }: Row,
  above: string,
  behind: string
): string[] => {
  const beside =
    /^[^\p{L}\p{N}/]*(?:(?:p|[A-Z]{2,3}|euros?)\s?){0,2}\/\s?(?<unit>\p{L}+)/u.exec(
      behind
    );
  const said = [
    ...`${text} ; ${above}`.matchAll(
      /(?<!\p{L})(?:per|pro|par|por)\s+(?<unit>\p{L}+)/giu
    ),
    ...[...above.matchAll(slashed)].filter(({ groups }) =>
      isOfPrice(groups?.before ?? "")
    ),
    ...(beside ? [beside] : []),
  ].map(({ groups }) => groups?.unit ?? "");
  // Each word by itself: beside the "EUR" of "EUR/m" the "m" would tell nothing.
  return [per ?? "", ...said]
    .flatMap((each) => each.match(/\p{L}[\p{L}\p{M}]*/gu) ?? [])
    .flatMap(wordsOf)
    .filter(
      (word) =>
        !alsoPieces.has(word) && !taxSaid.includes(word) && !isCurrency(word)
    );
};
/** The months in our languages: a price list is "per 15 januari". */
const months = languages.flatMap((language) =>
  Array.from({ length: 12 }, (_, month) =>
    folded(
      new Intl.DateTimeFormat(language, {
        month: "long",
        timeZone: "UTC",
      }).format(Date.UTC(2026, month))
    )
  )
);
/** Whether a price is for more than one: "per 100", "EUR / 1.000", but not "2025/2026", "per 1-1-2026" or "per 2026". */
const isForMany = (above: string) =>
  [
    ...above.matchAll(
      /(?:(?<!\p{L})(?:per|pro|par|por|je)\s+|(?<!\d\s?)\/\s?)(?<count>\d{1,3}(?:[., ]\d{3})+|\d+)(?![-./]?\d|\s?%)(?:\.?\s(?<next>\p{L}+))?/giu
    ),
  ].some(
    ({ groups: { count = "", next = "" } = {} }) =>
      countOf(count) !== 1 &&
      !/^20[2-3]\d$/u.test(count) &&
      !(
        next.length > 2 &&
        months.some((month) => month.startsWith(folded(next)))
      )
  );
/** Whether the row's price is for something else than what is counted. */
const isOtherUnit = (
  { per }: QuoteLine,
  units: string[],
  row: Row,
  above: string,
  { words, asked, after }: Wish
) => {
  // The word right after "pens: 5" is what they are counted in.
  const counted =
    /\d\W*$/u.test(asked) && !joins.test(after)
      ? wordsOf(/^[\s(]*(?<unit>\p{L}+)/u.exec(after)?.groups?.unit ?? "")
      : [];
  return (
    isForMany(`${above} ; per ${per ?? ""}`) ||
    ([above, ...row.cells.filter((cell) => wordsOf(cell).length === 1)].some(
      (text) => packed.test(text)
    ) &&
      !packed.test(asked)) ||
    counted.some((word) => !row.words.some((each) => near(word, each))) ||
    units.some(
      (word) => ![...words, ...counted].some((each) => near(word, each))
    )
  );
};
/** Whether `whole` has `word` in it, whatever its ending: "stools" in "barstool". */
const hasIn: Alike = (whole, word) =>
  word.length > 3 &&
  whole.includes(word.slice(0, Math.max(4, word.length - 3)));
/** Whether no file has anything like it: not a word of it in a product, a heading, or what is "on request" and so no row with a price. */
const isAbsent = (
  { row, price, others }: QuoteLine,
  words: string[],
  files: Reference[]
) => {
  const telling = words.filter(isTelling);
  return (
    row === null &&
    price === null &&
    others.length === 0 &&
    !files.some(({ text }) =>
      text
        .split("\n")
        .map(wordsOf)
        .some(
          (each) =>
            holds(each, words, near) ||
            each.some((word) =>
              telling.some((other) => hasIn(word, other) || hasIn(other, word))
            )
        )
    )
  );
};
/** What a line asks for, as the request has it. */
interface Wish {
  asked: string;
  /** What follows it there. */
  after: string;
  words: string[];
  /** Its numbers that aren't its count. */
  known: string[];
}
/** The customers a row has its price for, as it names or numbers them. */
const customersOf = (row: Row, item: string, forms: RegExp[]): string[] =>
  row.cells.flatMap((cell, at) => {
    if (over(row, at).some((heading) => customers.test(heading))) {
      // "All" are nobody's.
      return /\d/u.test(cell) || wordsOf(cell).some(isTelling) ? [cell] : [];
    }
    return cell.includes(item) || item.includes(cell)
      ? forms.flatMap((form) =>
          [...cell.matchAll(form)].flatMap(({ groups }) => groups?.name ?? [])
        )
      : [];
  });
/** Whether a row says nothing but its product and a price: any other word could be a unit, such as "m". */
const isBare = ({ cells }: Row, item: string) =>
  (
    plain(cells.join(" "))
      .replace(item, " ")
      .match(/\p{L}+/gu) ?? []
  )
    .map(folded)
    .every((word) => pieces.has(word) || isCurrency(word));
/** The amount a line takes from its row, and what stands around it, or null where it isn't there or isn't clear. */
const amountIn = (line: QuoteLine, row: Row) => {
  const numbers = amountsOf(row);
  const [amount, ...more] = numbersOf(line.price ?? "");
  // A name or a code can have the same number: a price stands behind it.
  const at = numbers.findLastIndex(
    (number) => number.value === amount?.value && !isArticle(number, row)
  );
  const found = numbers[at];
  const currency = line.currency ?? "";
  const marks = marksIn(row.cells.join(" ; "));
  const fits = marks.length > 0 ? currenciesOf(marks) : row.currencies;
  const value =
    found && more.length === 0 && fits.includes(currency)
      ? money(found.value, currency, row.thousands(currency))
      : null;
  return found && value
    ? {
        ...value,
        currency,
        heads: over(row, found.at),
        maybe: over({ ...row, from: row.since }, found.at, [
          ...row.headings.filter(({ at: head }) => head < row.from),
          ...row.unsure,
        ]).filter((cell) => !noPrice.test(cell)),
        behind: found.cell.slice(found.index + found.value.length),
        others: numbers.toSpliced(at, 1),
      }
    : null;
};
/** What is said of VAT with the price of `row`: by itself, else over it, else in the notes of its file. */
const taxOf = (row: Row, heads: string[]) => {
  const own = taxesIn(row.text);
  const above = heads.flatMap(taxesIn);
  const notes = own.length > 0 ? [] : row.notes;
  const [tax] = [...own, ...above, ...notes.flatMap(taxesIn)];
  const isOther = (cell: string) =>
    own.length === 0 && taxesIn(cell).some((other) => other !== tax);
  return {
    tax,
    own,
    isOther,
    // One that only says the same again isn't told.
    notes: notes.filter((note) => above.length === 0 || isOther(note)),
  };
};
/** The price in the row a line is for, or why it is asked about instead. */
const priceIn = (
  line: QuoteLine,
  { row, item }: { row: Row; item: string },
  wish: Wish,
  rows: Row[],
  forms = [company]
): Doubt | Priced => {
  const amount = amountIn(line, row);
  if (!amount) {
    return { why: "price", rows: [row] };
  }
  const { minor, scale, currency, heads, maybe, behind, others } = amount;
  const above = heads.join(" ; ");
  const { tax, own, isOther, notes } = taxOf(row, heads);
  if (
    own.length > 1 ||
    buying.test(above) ||
    (buying.test(row.text) && !buying.test(wish.asked))
  ) {
    return { why: "price", rows: [row] };
  }
  // A pack size, a tier, a second price or a size nobody asked for.
  const file = rows.filter((each) => each.file === row.file);
  const { known } = wish;
  const isExplained =
    known.every((number) =>
      amountsOf(row).some((each) => each.value === number)
    ) &&
    others.every(
      (number) => known.includes(number.value) || isCode(number, row, file)
    );
  const units = unitsOf(line, row, above, behind);
  const more = maybe.filter(
    (cell) =>
      cell.search(perWhat) !== -1 ||
      packed.test(cell) ||
      (isPriceName(cell) && saysMore(cell)) ||
      isOther(cell)
  );
  const beside = [...heads, ...more, ...notes];
  return isExplained && !isOtherUnit(line, units, row, above, wish)
    ? {
        row,
        item,
        // Also where its VAT is from, if not from the row itself.
        beside:
          saysMore(above) ||
          more.length > 0 ||
          (tax !== undefined && own.length === 0)
            ? [...new Set(beside)]
            : [],
        isEach: units.length === 0 && isBare(row, item),
        customers: customersOf(row, item, forms),
        tax,
        isTaxDoubted: beside.some(isOther),
        currency,
        minor,
        scale,
      }
    : { why: "unit", rows: [row] };
};
/** "Of the new table", behind "40 pieces": the request names the product itself. */
const ofWhat = /^\s*(?:(?:of|van|von|vom|de|del|des|du)(?!\p{L})|d['’])/iu;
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
  if (words.length === 0 && numbers.length === 0 && !ofWhat.test(after)) {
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
      rows,
      [company, meantFor]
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

/**
 * Whether a row names somebody `mail` doesn't: another customer's price,
 * whose name goes to nobody else either. All of the name counts, but for its
 * legal form: a word of it can stand in any request.
 */
const isAnothers = (one: Priced, mail: string[]) =>
  one.customers.some((name) => {
    const own = name.replaceAll(legalForms, "");
    return !(
      wordsOf(own).every((word) => mail.some((each) => same(each, word))) &&
      (own.match(/\d+/gu) ?? []).every((number) => mail.includes(number))
    );
  });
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
    if (!asked.some((each) => isFor(row, each, near))) {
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
/** A row that says more than its name is told whole, and with it what stands over its price: "Pen (Price per carton EUR)". */
const toldAs = ({ row, item, beside }: Priced) => {
  // Its other numbers are accounted for (`isExplained`).
  const said = saysMore(row.text.replaceAll(/\d/gu, " "), item)
    ? row.text
    : item;
  return beside.length > 0 ? `${said} (${beside.join(" ; ")})` : said;
};
interface PriceLine {
  asked: string;
  quantity: number | null;
  read: Priced;
}
/** Why a price can't stand beside the ones before it: its row is there already, or it can't be added to them. */
const clashOf = (
  before: PriceLine[],
  { quantity, read: one }: PriceLine
): Doubt | null => {
  if (before.some(({ read: { row } }) => row.text === one.row.text)) {
    return { why: "repeated", rows: [one.row] };
  }
  // Prices that aren't added up may stand in two currencies.
  const first = before.find((other) => other.quantity !== null);
  return quantity !== null &&
    first &&
    (first.read.currency !== one.currency || first.read.tax !== one.tax)
    ? { why: "currency", rows: [first.read.row, one.row] }
    : null;
};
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
  const isDoubted = lines.some(({ read: one }) => one.isTaxDoubted);
  for (const { quantity, read: one } of lines) {
    const { item, isEach, tax, minor, scale, currency } = one;
    const taxed = tax === undefined || isDoubted ? "" : taxWords[tax][language];
    const format = new Intl.NumberFormat(language, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
    });
    const price = format.format(minor / scale);
    if (quantity === null) {
      const said = `${item}: ${price} ${isEach ? perPiece[language] : ""}`;
      prices.push([said.trim(), taxed].filter(Boolean).join(", "));
    } else {
      total += minor * quantity;
      counted.push(
        `${item} × ${quantity} × ${price} = ${format.format((minor * quantity) / scale)}`
      );
      sum =
        `${totals[language]} ${format.format(total / scale)} ${taxed}`.trim();
    }
  }
  // Said of a total, so not where there is none.
  const left =
    sum !== "" && absent.length > 0
      ? `${notIncluded[language]}: ${absent.join(", ")}`
      : "";
  const text = [...counted, sum, left, ...prices].filter(Boolean).join("\n");
  return { total, text };
};
export const quote = (
  {
    lines,
    uncounted,
    language,
    isTold = false,
  }: {
    lines: QuoteLine[];
    uncounted: string[];
    language: (typeof languages)[number];
    /** Whether the reply names a price itself, for what no list has. */
    isTold?: boolean;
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
  const mail = (`${subject}\n${task}`.match(/[\p{L}\p{M}]+|\d+/gu) ?? []).map(
    folded
  );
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
    for (const one of found) {
      const next = { asked, quantity: line.quantity, read: one };
      const clash = clashOf(priceLines, next);
      if (clash) {
        ask(asked, clash.why, clash.rows);
      } else {
        priceLines.push(next);
      }
    }
  }
  // A price in the reply answers what no list has, and nothing else of it.
  if (lines.length === 0 && !isTold) {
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
  const matches = priceLines.map(({ asked, quantity, read: one }) => ({
    asked,
    item: toldAs(one),
    quantity,
    file: one.row.file,
    row: one.row.text,
  }));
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
      ...new Set(priceLines.flatMap(({ read: one }) => one.customers)),
    ],
    block: isPriced ? text : "",
  };
};

/** The prices `body` names, as it writes them. */
export const pricesNamed = (body: string): string[] => [
  ...new Set(pricesIn(body).map(({ shown }) => shown)),
];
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
  const about = [...new Set(wordsOf(`${request}\n${body}`))].filter(isTelling);
  const isListed = files.flatMap(rowsOf).some((row) =>
    // Also of a row whose price can't be read: that one is asked about.
    wordsOf(priced(row)?.item ?? row.cells.join(" ")).some(
      (word) =>
        !isCurrency(word) &&
        about.some(
          (each) =>
            same(each, word) ||
            // "Kruk" and "krukken".
            same(each, word + word.slice(-1))
        )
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

import { addMonths } from "@grasp-os/shared/admin/admin-account";
import {
  addDays,
  addWorkingDays,
  daysBetween,
} from "@grasp-os/shared/admin/org-record";
import type { Note } from "@grasp-os/shared/teammates";
import { stripIgnorables } from "@grasp-os/shared/visible-text";

import { destination } from "../home/mail-facts.ts";

// Which figures, dates, links and accounts of a reply stand in nothing its
// writer was given. A model that lacks a fact can make one up, or take a
// stranger's word for the company's, and neither shows in the reply. This
// reads what is written, not what is meant: a right number for the wrong
// thing, a claim without a figure and a figure in words all pass. So it
// tells a person where to look, and never decides about a reply.

/** A day of the year, and the year where the text says it, or a month of a year. */
interface Dated {
  day?: number;
  month: number;
  year?: string;
}
/** Something a text states. */
interface Fact {
  /** How freely an outsider's word for it can be repeated (`theirsAlone`). */
  kind: "link" | "account" | "money" | "percent" | "other";
  /** The same however it is laid out: "1.250,00", "1,250.00" and "1250". */
  key: string;
  /** The time a bare dot number ("9.00", "16.30") can also mean. */
  asTime?: string;
  /** The date it is the day or the year of, where its month is said too. */
  date?: Dated;
  /** As it stands in the text. */
  shown: string;
  /** What it comes to, for what can be reckoned with. */
  value?: number;
}
type Groups = Record<string, string | undefined>;
type Read = (
  shown: string,
  groups: Groups
) => (Omit<Fact, "shown"> & Partial<Fact>)[];

/** What our five languages call money. */
export const currencyWord =
  "(?:euros?|cents?|dollars?|d[oó]lar(?:es)?|pounds?|pfund|pond|libras?|livres?|franken|francs?|francos?|frank)";
/** What they call a share of a hundred. */
export const percentWord =
  "(?:percent|per cent|prozent|procent|por ?ciento|pour ?cent)";
/** The currencies written by their code. */
export const currencyCode = "(?:EUR|USD|GBP|CAD|JPY|CHF|AUD)";
/** Any of them, or a sign such as "€". */
export const currency = String.raw`(?:\p{Sc}|(?<!\p{L})(?:${currencyCode}|${currencyWord})(?!\p{L}))`;
const amount = String.raw`(?<!\d)\d{1,15}(?:[.,'’ ]\d{3}){0,4}(?:[.,]\d{1,2})?(?!\d)`;
const clock = String.raw`(?:[01]?\d|2[0-3])`;

/** What the figures of an amount come to: one or two after the last mark are its cents. */
const valueOf = (figures: string): number => {
  const cents = /[.,](?<cents>\d{1,2})$/u.exec(figures);
  const whole = cents ? figures.slice(0, cents.index) : figures;
  return Number(
    `${whole.replaceAll(/\D/gu, "")}.${cents?.groups?.cents ?? "0"}`
  );
};
/** A longer figure is a name rather than an amount: a number can't hold it. */
const numberKey = (figures: string): string => {
  const digits = figures.replaceAll(/\D/gu, "");
  return digits.length > 15 ? digits : String(valueOf(figures));
};
const timeKey = (hour: number, minute = "00") => `${hour}:${minute}`;
const dotTime = new RegExp(
  String.raw`^(?<at>${clock})\.(?<sharp>[0-5]\d)$`,
  "u"
);
const asDotTime = (figures: string): string | undefined => {
  const { at, sharp } = dotTime.exec(figures)?.groups ?? {};
  return at === undefined ? undefined : timeKey(Number(at), sharp);
};
/** The day of a date alone, as "the 12th" can mean the one of any month. */
const dayKey = (day: number | string) => `day ${day}`;
// A numeric match alone cannot convert an amount to a different currency.
// Keep ambiguous signs (especially "$") distinct from specific codes.
const moneyMark = new RegExp(currency, "iu");
const unitOf = ({ shown }: Fact) => {
  const mark = moneyMark.exec(shown)?.[0].toLowerCase();
  if (mark === undefined) {
    return "";
  }
  if (/^(?:€|euros?)$/u.test(mark)) {
    return "eur";
  }
  if (/^(?:£|pounds?|pfund|pond|libras?|livres?)$/u.test(mark)) {
    return "gbp";
  }
  if (/^(?:frank(?:en)?|francs?|francos?)$/u.test(mark)) {
    return "chf";
  }
  if (/^(?:dollars?|d[oó]lar(?:es)?)$/u.test(mark)) {
    return "$";
  }
  return mark;
};

const inKnown = (fact: Fact, known: ReadonlySet<string>) => {
  const { kind, key, asTime, date } = fact;
  if (kind === "money" && known.has(`money ${key}`)) {
    return known.has(`${unitOf(fact)} ${key}`);
  }
  return (
    known.has(key) ||
    (asTime !== undefined && known.has(asTime)) ||
    // "12 February" is as good as a 12 that may be of any month, and never as "12 January". Its year stands on its own: no loose 12 says which.
    (kind === "other" &&
      key !== date?.year &&
      known.has(date ? String(date.day) : dayKey(key)))
  );
};

/** The months as our five languages write them, whole or short, January first. */
const months = [
  "jan(?:uary?|uari|v|vier)?|ene(?:ro)?",
  "feb(?:ruary?|ruari|rero)?|févr?(?:ier)?",
  "mar(?:ch|s|zo)?|märz?|maart|mrt|mrz",
  "apr(?:il)?|abr(?:il)?|avr(?:il)?",
  "may|mai|mei|mayo",
  "june?|juni|juin|junio",
  "july?|juli|juil(?:let)?|julio",
  "aug(?:ust(?:us)?)?|ago(?:sto)?|août",
  "sept?(?:ember|iembre|embre)?",
  "o[ck]t(?:ober|obre|ubre)?",
  "nov(?:ember|embre|iembre)?",
  "de[cz](?:ember)?|déc(?:embre)?|dic(?:iembre)?",
];
const monthNames = months.map((names) => new RegExp(`^(?:${names})$`, "iu"));
const monthOf = (word: string) =>
  monthNames.findIndex((names) => names.test(word)) + 1;
const month = String.raw`(?:${months.join("|")})(?!\p{L})`;
const dayOfMonth = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
/** A day beside its month: its year, where one is said, is a fact of its own. */
const datedFacts = (date: Dated, shown: string) => [
  { kind: "other" as const, key: `${date.day}/${date.month}`, date, shown },
  ...(date.year === undefined
    ? []
    : [{ kind: "other" as const, key: date.year, date, shown: date.year }]),
];

/** An IBAN, often written in fours, in letters of one case: a word after it is no part of it. */
const iban = (letter: string) =>
  String.raw`${letter}{2}\d{2}(?:[ .-]?(?:${letter}|\d){4}){2,7}(?:[ .-]?(?=${letter}{0,2}\d)(?:${letter}|\d){1,3})?`;

/** How long an IBAN is, by its country. */
const ibanLengths: Readonly<Record<string, number>> = {
  AD: 24,
  AT: 20,
  BE: 16,
  BG: 22,
  CH: 21,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  EE: 20,
  ES: 24,
  FI: 18,
  FR: 27,
  GB: 22,
  GR: 27,
  HR: 21,
  HU: 28,
  IE: 22,
  IS: 26,
  IT: 27,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  MC: 27,
  MT: 31,
  NL: 18,
  NO: 15,
  PL: 28,
  PT: 25,
  RO: 24,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
};
/** Whether the check figures of an IBAN are right: moved to its end, its letters as 10 to 35, it leaves 1 when divided by 97. */
const checksOut = (account: string): boolean => {
  const figures = `${account.slice(4)}${account.slice(0, 4)}`.replaceAll(
    /[A-Z]/gu,
    (letter) => String(Number.parseInt(letter, 36))
  );
  return BigInt(figures) % 97n === 1n;
};
/**
 * The IBANs in `text` in whatever layout: whoever sent it chose that. What
 * only looks like one is told by its length and its check figures, and a list
 * of prices by their currency.
 */
const ibansIn = (text: string) =>
  [
    ...text.matchAll(
      /(?<![\p{L}\p{N}])(?=(?<run>[a-z]{2}[^\p{L}\p{N}\p{Sc}]{0,3}\d{2}(?:[^\p{L}\p{N}\p{Sc}]{0,3}[a-z\d]){11,30}))/giu
    ),
  ].flatMap(({ index, groups }) => {
    const { run = "" } = groups ?? {};
    const length = ibanLengths[run.slice(0, 2).toUpperCase()] ?? Infinity;
    const marks = [...run.matchAll(/[a-z\d]/giu)].slice(0, length);
    const key = marks.join("").toUpperCase();
    return marks.length === length && checksOut(key)
      ? [{ index, key, shown: run.slice(0, (marks.at(-1)?.index ?? 0) + 1) }]
      : [];
  });

/** The code of a country, or of a zone such as North America, after what calls abroad (ITU-T E.164). */
const abroad =
  /^(?:\+|00)(?:[17]|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|\d{3})(?=0?\d{7})/u;
/**
 * A phone number as it is dialled at home, without the 0 before it, so that
 * "+31 6 …" is "06-…". One of eleven figures or more that begins with neither
 * a "+" nor a 0 has left the "+" out.
 */
const dialled: Read = (shown) => [
  {
    kind: "other",
    key: shown
      .replaceAll(/[^+\d]/gu, "")
      .replace(/^(?=[1-9]\d{10})/u, "+")
      .replace(abroad, "")
      .replace(/^0/u, ""),
  },
];

/**
 * What a text can state, in the order it is looked for: each is taken out
 * before the next looks, so the figures of a date aren't also a price.
 */
const patterns: [RegExp, Read][] = [
  [
    new RegExp(
      String.raw`(?<![\p{L}\p{N}])(?:${iban("[A-Z]")}|${iban("[a-z]")})(?![\p{L}\p{N}])`,
      "gu"
    ),
    (shown) => [
      { kind: "account", key: shown.replaceAll(/[ .-]/gu, "").toUpperCase() },
    ],
  ],
  // "1." and "2)" before the items of a list, also in bold, state nothing:
  // after a colon it begins at 1, as "In stock: 14. Delivery within a week" is
  // no list. Nor is a date all by itself, as a fact is shown: "12. Februar".
  [
    new RegExp(
      String.raw`(?:(?<=^|[.;!?]\s|\n\s*)\d{1,2}|(?<=:\s)1)[.)](?=\s+\p{P}*\p{L})(?!\s+${month}$)`,
      "gimu"
    ),
    () => [],
  ],
  // French, in pairs: "01.55.50.14.32" begins as a date does.
  [/(?<![\d.-])0\d(?:[.-]\d{2}){4}(?![.-]?\d)/gu, dialled],
  // A day and a year, as a date with its month in words has them too.
  [
    /(?<!\d)(?:(?<year>\d{4})[-/.](?<month>\d{1,2})[-/.](?<day>\d{1,2})|(?<first>\d{1,2})(?<mark>[-/.])(?<second>\d{1,2})\k<mark>(?<last>\d{4}|\d{2}))(?!\d)/gu,
    (shown, { year, month: ofYear, day, first, second, last = "" }) =>
      datedFacts(
        {
          day: Number(day ?? first),
          month: Number(ofYear ?? second),
          year: year ?? (last.length === 4 ? last : `20${last}`),
        },
        shown
      ).map((fact) => ({ ...fact, shown })),
  ],
  // "11 February", "11. Februar 2027", "11 de febrero", "February 11, 2027".
  [
    new RegExp(
      String.raw`(?:(?<!\d[.,:]?|\p{Sc}\s?)(?<said>(?<day>${dayOfMonth})(?:\.|st|nd|rd|th|er|o|e|de|ste)?(?:\s+|-)?(?:(?:de|of)\s+)?(?<month>${month}))|(?<!\p{L})(?<said>(?<month>${month})\.?\s+(?<day>${dayOfMonth})(?:st|nd|rd|th)?)(?!\p{L}|[.,:]?\d|\s?(?:%|\.?m(?!\p{L})|${currency}|${percentWord}|(?:de\s)?${month})))(?:\.?,?(?:\s+|-)(?:de\s+)?(?<year>(?:19|20)\d{2})(?!\d))?`,
      "giu"
    ),
    (_, { said = "", day, month: name = "", year }) =>
      datedFacts(
        {
          day: Number(day),
          month: monthOf(name),
          ...(year === undefined ? {} : { year }),
        },
        said
      ),
  ],
  [
    new RegExp(
      String.raw`(?<of>${amount})[\s-]{0,3}(?:%|${percentWord}|pct(?!\p{L}))`,
      "giu"
    ),
    (_, { of = "" }) => [
      { kind: "percent", key: `${valueOf(of)}%`, value: valueOf(of) },
    ],
  ],
  // The key of a plain number: many a price list names no currency.
  [
    new RegExp(
      String.raw`${currency}\s?(?<after>${amount})|(?<before>${amount})(?:,-)?\s?${currency}`,
      "giu"
    ),
    (_, { after, before = "" }) => [
      {
        kind: "money",
        key: numberKey(after ?? before),
        value: valueOf(after ?? before),
      },
    ],
  ],
  // Unbroken; from a "+" or 0, in groups of any size; or in groups of two to four.
  // At least eight figures, and never "10 000 - 20 000" or "10 000-20 000".
  [
    /(?<![\p{L}\d]|\p{L}-|\d (?=\d{3}(?!\d)))(?=(?:[+ /\p{Pd}().]{0,4}\d){8})(?:[+0]\d{8,14}|\(?[+0]\d{1,4}\)?(?: ?\(\d{1,5}\)[ /\p{Pd}]{0,3}|[ /\p{Pd}]{1,3}(?:\(?\d{1,5}(?!\d)\)?[ /\p{Pd}]{0,3})?)(?:\d{7,12}|\d(?:[ -]?\d){4,12})|\(\d{1,4}\) \d{2,4}[ -]\d{2,4}|\d{1,4}(?<sep>[ -])\d{2,4}(?:\k<sep>\d{2,4}){1,4})(?!\d)/gu,
    dialled,
  ],
  [
    new RegExp(
      [
        String.raw`(?<!\d)(?<half>${clock})(?:[:.](?<past>[0-5]\d))?\s?(?<noon>[ap])(?:m(?!\p{L})|\.m\.)`,
        String.raw`(?<!\d[.,]?)(?<hour>${clock})(?:[:.](?<minute>[0-5]\d))?\s?(?:uur|uhr|h)(?!\p{L})(?:\s?(?<french>[0-5]\d)(?!\d))?`,
        String.raw`(?<!\d)(?<at>${clock}):(?<sharp>[0-5]\d)(?![.,]?\d)`,
      ].join("|"),
      "giu"
    ),
    (_, { half, past, noon, hour, minute, french, at, sharp }) => [
      {
        kind: "other",
        key:
          noon === undefined
            ? timeKey(Number(hour ?? at), minute ?? french ?? sharp)
            : timeKey(
                (Number(half) % 12) + (noon.toLowerCase() === "p" ? 12 : 0),
                past
              ),
      },
    ],
  ],
  // "November 2028", "noviembre de 2028": known by its year, as a year alone is.
  [
    new RegExp(
      String.raw`(?<!\p{L})(?<month>${month})\.?\s+(?:de\s+)?(?<year>(?:19|20)\d{2})(?![.,]?\d)`,
      "giu"
    ),
    (_, { month: name = "", year = "" }) => [
      { kind: "other", key: year, date: { month: monthOf(name), year } },
    ],
  ],
  // What a mail numbers for itself, or for the reply to point back to, states
  // nothing: "Point 1:", "as to your point 3". Not "at this point 3 desks".
  [
    /(?<!\p{L}|th(?:is|at)\s)(?:points?|punkt|punt|punto|steps?|stap|schritt|paso|étape|options?|optie|opción)\s\d{1,2}(?![\p{L}\d]|[.,:]\d)/giu,
    () => [],
  ],
  // By its name, not by the word after it: "room 1 comes" is no "1 comes".
  [
    /(?<!\p{L})(?:rooms?|kamer|zimmer|raum|sala|salle)\s(?<number>\d{1,4})(?![\p{L}\d]|[.,:]\d)/giu,
    (_, { number = "" }) => [
      { kind: "other", key: numberKey(number), value: Number(number) },
    ],
  ],
  // Shown with what it counts or numbers: "5 working", "R-17".
  [
    /(?<=(?<name>\p{L}{1,9}-)?)(?<figures>(?<!\d)\d{1,3}(?: \d{3})+(?!\d)|\d+(?:[.,'’]\d+)*)(?=(?<unit>[ -]\p{L}+)?)/gu,
    (_, { name = "", figures = "", unit = "" }) => {
      const asTime = name === "" ? asDotTime(figures) : undefined;
      return [
        {
          kind: "other",
          key: numberKey(figures),
          ...(asTime === undefined ? {} : { asTime }),
          shown: `${name}${figures}${unit}`,
          value: valueOf(figures),
        },
      ];
    },
  ],
];

/** One address, with its scheme and "www." or without. */
const linkKey = (link: string) =>
  link
    .toLowerCase()
    .replace(/^(?:https?:\/\/)?(?:www\.)?/u, "")
    .replace(/\/$/u, "");

/** `text` as it is read: a character nobody sees can't split a figure in two. */
const seen = (text: string) => stripIgnorables(text, "plain").normalize("NFKC");

/** What `text` states in figures, links and accounts. */
const factsOf = (text: string): Fact[] => {
  const facts: Fact[] = [];
  const unlinked = seen(text).replaceAll(destination, (match) => {
    const shown = match.replace(/(?<![.,;:!?)])[.,;:!?)]+$/u, "");
    facts.push({ kind: "link", key: linkKey(shown), shown });
    return " ";
  });
  let rest = "";
  let from = 0;
  for (const { index, key, shown } of ibansIn(unlinked)) {
    facts.push({ kind: "account", key, shown });
    rest += `${unlinked.slice(from, index)} `;
    from = Math.max(from, index + shown.length);
  }
  rest += unlinked.slice(from);
  for (const [pattern, read] of patterns) {
    for (const { 0: shown, groups = {} } of rest.matchAll(pattern)) {
      for (const fact of read(shown, groups)) {
        facts.push({ shown: shown.trim(), ...fact });
      }
    }
    rest = rest.replaceAll(pattern, " ");
  }
  return facts;
};

/** What the facts of these kinds come to, each value once. */
const valuesOf = (
  kinds: readonly Fact["kind"][],
  facts: readonly Fact[]
): number[] => [
  ...new Set(
    facts.flatMap(({ kind, value }) =>
      value !== undefined && kinds.includes(kind) ? [value] : []
    )
  ),
];

/** The numbers people write out, from two on: "one" is an article too, and French writes seventeen to nineteen as two words. */
const written = new Map(
  [
    "two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty",
    "zwei drei vier fünf sechs sieben acht neun zehn elf zwölf dreizehn vierzehn fünfzehn sechzehn siebzehn achtzehn neunzehn zwanzig",
    "twee drie vier vijf zes zeven acht negen tien elf twaalf dertien veertien vijftien zestien zeventien achttien negentien twintig",
    "dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis diecisiete dieciocho diecinueve veinte",
    "deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize - - - vingt",
  ].flatMap((words) =>
    words.split(" ").map((word, at): [string, number] => [word, at + 2])
  )
);
const writtenIn = (text: string): number[] =>
  (
    seen(text)
      .toLowerCase()
      .match(/\p{L}+/gu) ?? []
  ).flatMap((word) => written.get(word) ?? []);

/** The keys of all that a reply can rest on in `texts`. */
const knownIn = (texts: readonly string[]): Set<string> => {
  const known = new Set<string>();
  for (const text of texts) {
    for (const fact of factsOf(text)) {
      const { kind, key, asTime, date, value } = fact;
      if (kind === "money") {
        known.add(`money ${key}`);
        known.add(`${unitOf(fact)} ${key}`);
      }
      known.add(key);
      if (date?.day !== undefined) {
        known.add(dayKey(date.day));
      }
      if (asTime !== undefined) {
        known.add(asTime);
      }
      if (kind === "link" && !key.includes("@")) {
        known.add(key.replace(/[/?#].*$/su, ""));
      }
      // The first hour of "10-18 h" is a number alone.
      if (value !== undefined && Number.isInteger(value) && value <= 24) {
        known.add(timeKey(value));
      }
    }
    for (const number of writtenIn(text)) {
      known.add(String(number));
    }
  }
  return known;
};

/** `text` without `shown`, where that stands on its own: the 4 of "4 boxes" is not the one in "14 days". */
const without = (text: string, shown: string) =>
  text.replaceAll(shown, (match, at: number) =>
    /\d[.,]?$/u.test(text.slice(0, at)) ||
    /^[.,]?\d/u.test(text.slice(at + shown.length))
      ? match
      : " "
  );

/** A half, a third and a quarter in words, where they are no hour, no turn and no part of a year. What is paid "in two parts" is paid by halves. */
const partWords: [RegExp, number][] = [
  [
    /(?<![\p{L}\d]|\d[.,])(?:(?:two|2)\s(?:equal\s)?(?:parts|payments|instal?lments)|(?:zwei|2)\s(?:gleichen?\s)?(?:teilen?|raten|zahlungen)|(?:twee|2)\s(?:gelijke\s)?(?:delen|termijnen|betalingen)|in\s(?:twee|2)\skeer|(?:dos|2)\s(?:partes|pagos|plazos|cuotas)|(?:deux|2)\s(?:parties|paiements|versements)|en\s(?:deux|2)\sfois)(?!\p{L})/iu,
    50,
  ],
  [
    /(?<!\p{L})(?:hal(?:f(?!(?:[\s-]+an?)?[\s-]+(?:hour|day|year|past|een|twee|drie|vier|vijf|zes|zeven|acht|negen|tien|elf|twaalf|uur|jaar|\d))|ves)|hälften?|helft(?:en)?|mitad|moitié)(?!\p{L})/iu,
    50,
  ],
  [
    /(?<!\p{L})(?:(?:a|one)[\s-]third|drittel|(?:een|één)[\s-]derde|tercio|(?:un|le)\stiers)(?!\p{L})/iu,
    100 / 3,
  ],
  [
    /(?<!\p{L})(?:(?:a|one)[\s-]quarter(?!\s(?:past|to|of\san))|viertel(?!\s(?:nach|vor))|kwart(?!\s(?:over|voor))|cuarta\sparte|(?:un|le)\squart(?!\sd))(?!\p{L})/iu,
    25,
  ],
];
/** The shares of a hundred that `text` says in words. */
const partsIn = (text: string): number[] =>
  partWords.flatMap(([words, share]) =>
    words.test(seen(text)) ? [share] : []
  );

/** A share said in words, such as "forty percent": which one isn't read. */
const worded = new RegExp(String.raw`\p{L}[\s-]${percentWord}`, "iu");

/** `text` without the figures, links and accounts that `asked` said first, a share also where one of them has it in words: a reply that repeats a claim doesn't make it the company's word. */
export const withoutTheirs = (
  text: string,
  asked: readonly string[]
): string => {
  const theirs = knownIn(asked);
  const shares = asked.flatMap(partsIn);
  const anyShare = asked.some((said) => worded.test(seen(said)));
  let own = seen(text);
  for (const fact of factsOf(text)) {
    if (
      inKnown(fact, theirs) ||
      (fact.kind === "percent" &&
        (anyShare || shares.some((share) => share === fact.value)))
    ) {
      own = without(own, fact.shown);
    }
  }
  for (const [words, share] of partWords) {
    if (anyShare || shares.includes(share) || theirs.has(`${share}%`)) {
      own = own.replaceAll(new RegExp(words, "giu"), " ");
    }
  }
  return own;
};

/** Says that an amount comes off a price, in five languages, and is no "less than 30 euros". */
const comesOff =
  /(?<!\p{L})(?:off|less(?! than)|minus|discount|deduct|korting|minder(?! dan)|eraf|aftrekken|rabatt|nachlass|weniger(?! als)|abziehen|abzug|descuento|menos(?! de)|rebaja|remise|réduction|moins(?! de))(?!\p{L})/iu;
/** Refuses what is said with it, and is no "invoice no. 12". */
const refuses =
  /(?<!\p{L})(?:no(?!\.)|(?:can)?not|\p{L}+n['’]t|never|without|niet|nooit|geen|zonder|nicht|nie|kein\p{L}{0,2}|ohne|nunca|sin|ning(?:ún|una)|tampoco|pas|jamais|sans|aucune?)(?!\p{L})/iu;
/** A yes, in five languages. */
const yes =
  "yes|yep|yeah|correct|right|exactly|sure|ok(?:ay)?|(?:that|it)(?:['’]s| is) (?:right|correct|fine|ok(?:ay)?)|ja|jawohl|klopt|juist|akkoord|prima|(?:dat|het) (?:klopt|is (?:goed|juist|correct))|genau|richtig|stimmt|korrekt|einverstanden|das (?:stimmt|passt|ist (?:richtig|korrekt))|sí|si|correcto|exacto|vale|de acuerdo|(?:es|está) (?:así|bien|correcto)|oui|exact|exactement|d['’]accord|c['’]est (?:ça|bon|exact|correct|juste)";
/** What a yes is said with, and changes nothing in it. */
const politely =
  "please|thanks|thank you|graag|bedankt|dank je(?: wel)?|bitte|gerne?|danke|por favor|gracias|merci";
/** An answer that says yes and nothing besides: any other word may be a condition, a correction or a no. */
const onlyYes = new RegExp(
  `^¡?(?:${yes})(?:[\\s,.!]+¡?(?:${yes}|${politely}))*[\\s.!]*$`,
  "iu"
);
/**
 * What a reviewer vouches for in `remark`. An answer to one of a draft's
 * questions comes with the question before it, a line each ("Is it 30 days?:
 * no, 14", the page's open-questions.tsx), and a question may propose a
 * figure of the customer's: that is the reviewer's word only where they said
 * no more than yes to it.
 */
export const vouchedIn = (remark: string): string =>
  remark
    .split("\n")
    .map((line) => {
      const end = line.lastIndexOf("?: ");
      const answer = line.slice(end + 3).trim();
      return end === -1 || onlyYes.test(answer) ? line : answer;
    })
    .join("\n");

/** The questions that `remark` answers, as `vouchedIn` reads them, without their question mark. */
export const answeredBy = (remark: string): string[] =>
  remark.split("\n").flatMap((line) => {
    const end = line.lastIndexOf("?: ");
    return end === -1 ? [] : [line.slice(0, end)];
  });

/** What a reviewer takes off in each part of `remark`, the lower amount of "285 euros less 30": "add 30 euros", "no 30 euros off" and "30 euros off?" take off nothing. */
const takenOffIn = (remark: string, unit: string): number[] =>
  seen(remark)
    .split(/(?<=[.!?;])\s+|\n+/u)
    .filter((sentence) => !sentence.includes("?"))
    .flatMap((sentence) => sentence.split(/,\s+/u))
    .filter((part) => comesOff.test(part) && !refuses.test(part))
    .flatMap((part) =>
      valuesOf(
        ["money"],
        factsOf(part).filter((fact) => unitOf(fact) === unit)
      )
        .toSorted((one, other) => one - other)
        .slice(0, 1)
    );

type TaxLabel = "added" | "excluded" | "included" | "none";

const taxWord = String.raw`(?:VAT|btw|MwSt|USt|TVA|IVA)`;
const saysTax = new RegExp(String.raw`(?<!\p{L})${taxWord}(?!\p{L})`, "iu");
/** Says that a price is without its tax, in five languages: "excluding 20% VAT", "TVA 20 % en sus". */
const untaxed =
  /(?<!\p{L})(?:(?:excl\p{L}*|exkl\p{L}*|plus|without|before|zonder|zzgl|zuzüglich|ohne|hors|sin|más)\.?\s(?:(?!in[ck]l)[^\s,]+\s){0,3}(?:VAT|btw|MwSt|USt|TVA|IVA)(?:\s*\(?\s*\d{1,2}(?:[.,]\d{1,2})?\s*%\)?)?|(?:VAT|TVA|IVA)(?:\s(?:is|est|es|\d{1,2}(?:[.,]\d{1,2})?\s*%)){0,2}\s(?:extra|on top|en sus|aparte))/iu;
const untaxedAll = new RegExp(untaxed.source, "giu");
/** Says that tax is already included in the price, in five languages. */
const taxed =
  /(?<!\p{L})(?:in[ck]l\p{L}*|includ\p{L}*|inbegrep\p{L}*|enthalt\p{L}*|compris\p{L}*|ttc|brutto)(?!\p{L})/iu;
/** A tax rate named beside VAT/btw/MwSt/TVA/IVA, so it is not read as a discount or deposit share. */
const taxRate =
  /(?<!\p{L})(?:\d{1,2}(?:[.,]\d{1,2})?\s*%\s+)?(?:VAT|btw|MwSt|USt|TVA|IVA)(?:\s*\(?\s*\d{1,2}(?:[.,]\d{1,2})?\s*%\)?)?/giu;
const taxPct = String.raw`\d{1,2}(?:[.,]\d{1,2})?\s*%`;
const taxAmount = String.raw`(?:${taxWord}\.?(?:\s*(?:\(\s*)?${taxPct}\)?)?)`;
// Only a rate or definite article/preposition (or a coordinated noun + conjunction
// like "delivery and VAT") may sit before VAT/btw/MwSt/TVA/IVA, and a following
// document noun ("VAT invoice", "btw-factuur") describes paperwork rather than tax.
const taxQual = String.raw`(?:(?:${taxPct}|the|de|het|die|der|el|la|les|du|des)\s+){0,3}`;
const taxAfter = String.raw`(?![\p{L}-]|\s+(?:invoices?|receipts?|numbers?|returns?|certificates?|factur(?:es?|as?|en)|factuur|rechnung(?:en)?|belege?|reçus?|recibos?)(?!\p{L}))`;
const taxCoord = String.raw`(?:\p{L}+(?:['’-]\p{L}+)?\s+){1,2}(?:and|en|und|y|et|&)\s+`;
const taxInclTarget = String.raw`(?:${taxCoord})?${taxQual}${taxAmount}${taxAfter}`;
const taxAdded = new RegExp(
  String.raw`(?<!\p{L})(?:(?:plus|zzgl|zuzüglich|más)\.?\s+${taxQual}${taxAmount}${taxAfter}|${taxAmount}(?:\s+(?:is|est|es|${taxPct})){0,2}\s+(?:extra|on top|en sus|aparte)(?!\p{L}))`,
  "iu"
);
const taxNegWord = String.raw`(?:not|nicht|niet|pas|no|non|\p{L}+n['’]t)`;
const taxNegAdv = String.raw`(?:yet|already|currently|still|noch|mehr|meer|encore|nog|al|todavía|aún|está|es|se|ist|is|est|wordt|wird)`;
const taxInclStem = String.raw`(?:in[ck]l\p{L}*|inbegr(?:ep|iff)\p{L}*|enthalt\p{L}*|compris\p{L}*|comprend\p{L}*)`;
const taxExclStem = String.raw`(?:excl\p{L}*|exkl\p{L}*)`;
const taxExcluded = new RegExp(
  String.raw`(?<!\p{L})(?:(?:${taxExclStem}|without|before|zonder|ohne|hors|sans|sin|no(?!\.)|geen|kein\p{L}{0,2})\.?\s+${taxQual}${taxAmount}${taxAfter}|(?:${taxNegWord}\s+(?:${taxNegAdv}\s+)?${taxInclStem}|(?:n['’]inclut|ne\s+comprend)\s+pas|${taxInclStem}\s+(?:pas\s+(?:la|de)|kein\p{L}{0,2}))\.?\s+${taxInclTarget}|${taxAmount}\s+(?:(?:is|are|est|es|está|ist|wordt|wird)\s+)?(?:(?:(?:nog|noch|todavía|aún)\s+)?${taxNegWord}\s+(?:${taxNegAdv}\s+){0,2}${taxInclStem}|n['’]est\s+pas\s+(?:encore\s+)?${taxInclStem}|${taxExclStem}\.?|separate(?:ly)?)(?!\p{L}))`,
  "iu"
);
const taxIncluded = new RegExp(
  String.raw`(?<!\p{L})(?:(?:ttc|brutto)(?!\p{L})|(?:in[ck]l\p{L}*|with|met|mit|avec|con)\.?\s+${taxInclTarget}|${taxAmount}\s+(?:(?:is|are|est|es|está|ist|wordt|wird)\s+)?${taxInclStem}\.?(?!\p{L}))`,
  "iu"
);
/** The tax that comes on top of the prices in `texts`: none where one names it and doesn't say so. */
const taxesOn = (texts: readonly string[]): number[] => {
  const named = texts
    .flatMap((text) => seen(text).split(/(?<=(?<![ckg]l)[.!?;])\s+|\n+/u))
    .filter(
      (sentence) =>
        saysTax.test(sentence) &&
        (sentence.includes("%") || taxed.test(sentence))
    );
  return named.every((sentence) => untaxed.test(sentence))
    ? valuesOf(
        ["percent"],
        named.flatMap((sentence) => factsOf(untaxed.exec(sentence)?.[0] ?? ""))
      )
    : [];
};

/** The numbers `texts` say that can count something. */
const countsIn = (texts: readonly string[]): number[] =>
  [
    ...valuesOf(
      ["other"],
      // An hour counts nothing.
      texts.flatMap(factsOf).filter(({ asTime }) => asTime === undefined)
    ),
    ...texts.flatMap(writtenIn),
  ].filter((count) => Number.isInteger(count) && count > 1 && count <= 100);

/** A deadline or room number beside a price ("within 14 days", "room 4") counts nothing. */
const nonCountBeside =
  /(?<!\p{L})(?:(?:within|after|before|binnen|na|voor|innerhalb(?:\s+von)?|nach|vor|dentro\s+de|después\s+de|antes\s+de|sous|après|avant)\s+\d{1,3}[\s-](?:(?:working|business)[\s-]days?|werktage?n?|arbeitstage?n?|werkdag(?:en)?|días?\s(?:hábil(?:es)?|laborables?)|jours?\s(?:ouvrés?|ouvrables?)|days?|tage?n?|dag(?:en)?|días?|jours?|weeks?|wochen?|weken|semanas?|semaines?|months?|monate?n?|maand(?:en)?|mes(?:es)?|mois|years?|jahre?n?|jaar|jaren|años?|ans?|années?)|(?:rooms?|kamer|zimmer|raum|sala|salle)\s+\d{1,4})(?![\p{L}\d])/giu;

// Classify tax phrases clause by clause so negation or "with" on another item
// (e.g. "delivery not included", "with delivery") never leaks onto VAT.
const taxInClause = (clause: string): TaxLabel => {
  if (taxAdded.test(clause)) {
    return "added";
  }
  if (taxExcluded.test(clause)) {
    return "excluded";
  }
  if (taxIncluded.test(clause)) {
    return "included";
  }
  return "none";
};

const taxOf = (text: string, fromEnd = false): TaxLabel => {
  const clauses = text.split(
    /[,;:\n]|\((?!\s*\d{1,2}(?:[.,]\d{1,2})?\s*%\s*\))/u
  );
  if (fromEnd) {
    clauses.reverse();
  }
  for (const clause of clauses) {
    const found = taxInClause(clause);
    if (found !== "none") {
      return found;
    }
  }
  return "none";
};

const taxLabelOf = (
  suffixTax: TaxLabel,
  prefixTax: TaxLabel,
  opening: TaxLabel,
  previous: TaxLabel
): TaxLabel => {
  // "€251 plus VAT" still names the net amount; the addition applies to the next total.
  if (suffixTax !== "none") {
    return suffixTax === "added" ? "excluded" : suffixTax;
  }
  if (prefixTax !== "none") {
    return prefixTax;
  }
  if (opening !== "none") {
    return opening;
  }
  return previous;
};

/** The amounts in `texts`, each with the numbers said beside it ("2 windows at €68", "€68 x 2"), whether it comes off, and whether its sentence or list ends with it. */
const amountsIn = (texts: readonly string[]) => {
  let carry: TaxLabel = "none";
  return texts
    .flatMap((text) =>
      seen(text).split(/(?<=(?<![ckg]l)[.!?])[^\S\n]+|\n\s*\n/u)
    )
    .flatMap((part, sentence) => {
      let rest = part;
      const previous = carry;
      carry = "none";
      let opening: TaxLabel = "none";
      let carriedPrefix: TaxLabel = "none";
      return factsOf(part)
        .filter(({ kind }) => kind === "money")
        .map((fact, at, list) => {
          const next = list[at + 1];
          const [before = ""] = rest.split(fact.shown, 1);
          rest = rest.slice(before.length + fact.shown.length);
          if (at === 0) {
            opening = taxOf(before, true);
          }
          const [clause = ""] = before
            // An aside, and the 2 of "m²".
            .replaceAll(/\([^()]*\)|\p{L}\d+/gu, "")
            .replace(/[:(]\s*$/u, "")
            .split(/[.,;:]\s|\n|\s(?:and|en|und|y|et)\s/u)
            .slice(-1);
          const [after = ""] =
            /^[^.,;:\n\p{Sc}%]*?(?=[.,;:\n]|\s(?:and|en|und|y|et)\s|$)/u.exec(
              rest
            ) ?? [];
          const around = `${clause} ${after}`;
          const gap =
            next === undefined ? rest : (rest.split(next.shown, 1)[0] ?? "");
          const [ownSuffix = ""] =
            next === undefined
              ? [gap]
              : (/^(?:\s*\([^():;\n,]+(?=[,;])|(?:[^,;:\n(]|\([^()]*\))*)/u.exec(
                  gap
                ) ?? []);
          const suffixTax = taxOf(ownSuffix);
          const prefixTax = at === 0 ? opening : carriedPrefix;
          if (next === undefined) {
            if (taxOf(rest, true) === "added") {
              carry = "added";
            }
          } else {
            const nextPrefixTax = taxOf(gap.slice(ownSuffix.length), true);
            if (nextPrefixTax !== "none") {
              carriedPrefix = nextPrefixTax;
            } else if (suffixTax === "added") {
              carriedPrefix = "added";
            } else {
              carriedPrefix = "none";
            }
          }
          return {
            fact,
            value: fact.value ?? 0,
            beside: countsIn([
              clause.replaceAll(nonCountBeside, " "),
              after.replaceAll(nonCountBeside, " "),
            ]),
            isOff: comesOff.test(around) && !refuses.test(around),
            tax: taxLabelOf(
              suffixTax,
              prefixTax,
              opening,
              at === 0 ? previous : "none"
            ),
            tailTax: next === undefined ? taxOf(rest, true) : suffixTax,
            sentence,
          };
        });
    });
};
/** A VAT rate is never a discount or deposit share unless the company also names it apart from tax. */
const usableSharesOf = (
  ours: readonly string[],
  taxRateSet: ReadonlySet<number>,
  shares: number[]
): number[] => {
  if (taxRateSet.size === 0 || !shares.some((share) => taxRateSet.has(share))) {
    return shares;
  }
  const nonTaxShares = new Set([
    ...valuesOf(
      ["percent"],
      ours.flatMap((text) =>
        factsOf(seen(text).replaceAll(untaxedAll, " ").replaceAll(taxRate, " "))
      )
    ),
    ...ours.flatMap(partsIn),
  ]);
  return shares.filter(
    (share) => !taxRateSet.has(share) || nonTaxShares.has(share)
  );
};

/**
 * The totals in `draft` that its amounts come to: always all of them since the
 * last total, so that none is forgotten, each as often as the reply says
 * beside it, with a share off or the tax on top. A total stands for its parts
 * in the next one, and can also come before them.
 */
const totalsIn = (
  amounts: ReturnType<typeof amountsIn>,
  ours: readonly string[],
  ourTaxRates: readonly number[],
  shares: number[],
  isOwn: (fact: Fact) => boolean
): { totals: Set<(typeof amounts)[number]>; untaxed: number[] } => {
  // The 8 of "8 yard skip: £290" is the company's name for it.
  const names = new Set(
    amountsIn(ours).flatMap(({ value, beside }) =>
      beside.map((name) => `${name} ${value}`)
    )
  );
  const taxRateSet = new Set(ourTaxRates);
  const usableShares = usableSharesOf(ours, taxRateSet, shares);
  type Amount = (typeof amounts)[number];
  const totals = new Set<Amount>();
  const untaxedTotals: number[] = [];
  const taxes = [...taxRateSet];
  let sum = 0;
  let netSum = 0;
  let taxedSum = false;
  let settled = false;
  let partTax: TaxLabel = "none";
  let ahead: Amount[] = [];
  let isLost = false;
  const reset = () => {
    sum = 0;
    netSum = 0;
    taxedSum = false;
    settled = false;
    partTax = "none";
  };
  const restatesNet = (value: number, label: TaxLabel) =>
    taxedSum &&
    netSum !== 0 &&
    label !== "included" &&
    Math.abs(netSum - value) < 0.0051;
  const matches = ({ value, tax }: Amount, fallback: TaxLabel = "none") => {
    const label = tax === "none" ? fallback : tax;
    if (sum === 0) {
      return false;
    }
    if (restatesNet(value, label)) {
      return true;
    }
    return [
      ...((!taxedSum && label === "included" && taxes.length > 0) ||
      (taxedSum && label === "excluded")
        ? []
        : [0, ...usableShares.flatMap((share) => [share, 100 - share])]),
      ...(!taxedSum && (label === "added" || label === "included")
        ? taxes.map((share) => -share)
        : []),
    ].some((less) => Math.abs(sum * (1 - less / 100) - value) < 0.0051);
  };
  const record = (entry: Amount, includesTax: boolean) => {
    totals.add(entry);
    if (!includesTax) {
      untaxedTotals.push(entry.value);
    }
  };
  const settle = () => {
    if (sum !== 0 && ahead.length > 0) {
      // Each leading amount describes the same parts. Checking a gross
      // total must not turn the net sum of those parts into a gross sum.
      for (const entry of ahead) {
        if (matches(entry, partTax)) {
          record(entry, taxedSum || entry.value > sum + 0.0051);
        } else {
          isLost = true;
        }
      }
      ahead = [];
      settled = true;
    }
  };
  for (const [index, entry] of amounts.entries()) {
    const { fact, value, beside, isOff } = entry;
    if (isOwn(fact)) {
      if (taxedSum || settled) {
        // Start a fresh sum after a taxed total or a settled leading total.
        reset();
        isLost = false;
      }
      sum += beside
        .filter((count) => !names.has(`${count} ${value}`))
        .reduce((product, count) => product * count, isOff ? -value : value);
      if (entry.tailTax !== "none") {
        partTax = entry.tailTax;
      }
    } else {
      if (ahead.length === 0 || matches(entry)) {
        settle();
      } else if (sum !== 0) {
        // A non-total entry in the same sentence or list means `ahead` left a part out.
        isLost = true;
        ahead = [];
      }
      if (!isLost && matches(entry)) {
        if (restatesNet(value, entry.tax)) {
          sum = value;
          taxedSum = false;
          settled = true;
          record(entry, false);
        } else {
          if (!taxedSum && value > sum + 0.0051) {
            netSum = sum;
            taxedSum = true;
          }
          sum = value;
          record(entry, taxedSum);
        }
      } else {
        reset();
        ahead.push(entry);
      }
    }
    if (entry.sentence !== amounts[index + 1]?.sentence) {
      settle();
    }
  }
  return { totals, untaxed: untaxedTotals };
};

const toCents = (values: number[]) =>
  new Set(values.map((value) => Math.round(value * 100)));
/**
 * Whether `sum` is one of `prices` so many times, two of them together or one
 * less the other, or one of `shares` of that or what it leaves. All of them
 * stand in the reply or in the mail it answers, so its reader can follow the
 * sum. A price that only the pieces it cites have (`cited`) counts so many
 * times, and beside one that does stand there: two of those alone make too
 * many sums. With such pieces so many of one and another together count too;
 * without, never, as in an order of ten lines many an amount is one by chance.
 * Its reviewer can follow one more: an amount they took `off` themselves,
 * from any of `all` the company's.
 */
const addsUp = (
  sum: number,
  {
    prices,
    cited,
    counts,
    shares,
    all,
    off,
  }: Record<"prices" | "cited" | "counts" | "shares" | "all" | "off", number[]>
): boolean => {
  const cents = Math.round(sum * 100);
  const named = toCents(prices);
  const either = toCents([...prices, ...cited]);
  const known = toCents(all);
  return (
    [...toCents(off)].some((less) => known.has(cents + less)) ||
    [...either].some((price) =>
      [1, ...counts].some((count) => {
        const times = price * count;
        const others = named.has(price) ? either : named;
        return (
          (count > 1 && times === cents) ||
          ((count === 1 || cited.length > 0) &&
            [cents - times, times - cents].some(
              (other) => other !== price && others.has(other)
            )) ||
          (named.has(price) &&
            shares.some((share) =>
              [share, 100 - share].some(
                (part) => Math.round((times * part) / 100) === cents
              )
            ))
        );
      })
    )
  );
};

const yearWord = "years?|jahre?n?|jaar|jaren|años?|ans?|années?";
const saysYear = new RegExp(
  String.raw`(?<!\p{L})(?:${yearWord})(?!\p{L})`,
  "iu"
);
/** The ISO day a number of these from another ends. */
const endOf = { working: addWorkingDays, day: addDays, month: addMonths };
/** What a term is counted in, and how many of which: working days first, as "days" stands in them. */
const termUnits: [string, keyof typeof endOf, number][] = [
  [
    String.raw`(?:working|business)[\s-]days?|werktage?n?|arbeitstage?n?|werkdag(?:en)?|días?\s(?:hábil(?:es)?|laborables?)|jours?\s(?:ouvrés?|ouvrables?)`,
    "working",
    1,
  ],
  [String.raw`days?|tage?n?|dag(?:en)?|días?|jours?`, "day", 1],
  ["weeks?|wochen?|weken|semanas?|semaines?", "day", 7],
  ["months?|monate?n?|maand(?:en)?|mes(?:es)?|mois", "month", 1],
  [yearWord, "month", 12],
];
const term = new RegExp(
  String.raw`(?<![\p{L}\d]|\d[.,])(?<count>\d{1,3}|\p{L}+)[\s-](?:${termUnits
    .map(([names], at) => `(?<unit${at}>${names})`)
    .join("|")})(?!\p{L})`,
  "giu"
);
/**
 * One the company says to lie before something: "10 days ahead", "10 days or
 * more before the course". Only before what a day is: "10 dagen voor 50 euro"
 * and "10 Tage vor Ort" count nothing back.
 */
const termAhead = new RegExp(
  String.raw`${term.source}(?=['’]?(?:\s(?:written|(?:or|oder|of|o|ou)\s(?:more|mehr|meer|más|plus)))?\s(?:ahead|before(?:hand)?|prior\sto|in\sadvance|notice|vor(?:her)?(?!\sort(?!\p{L}))|im\svoraus|vooraf|voor(?=\s(?:de(?!\sprijs)|het|uw|je|aanvang|aankomst|vertrek)(?!\p{L}))|vóór|van\stevoren|antes|de\s(?:antel|anticip)ación|avant|à\sl['’]avance)(?!\p{L}))`,
  "giu"
);
/** A term as it is known: "2 years" and "24 months" are one. */
const termKey = (count: number, unit: keyof typeof endOf) => `${count} ${unit}`;
/** The terms `text` names, such as "5 working days", each the same in any language: the number it says, and the day one ends, or began when counted back. */
const termsIn = (
  text: string,
  pattern = term,
  way: 1 | -1 = 1
): Map<string, { said: number; ends: (from: string) => string }> =>
  new Map(
    [...seen(text).matchAll(pattern)].flatMap(({ groups = {} }) => {
      const word = groups.count?.toLowerCase() ?? "";
      const said = written.get(word) ?? Number(word);
      const at = termUnits.findIndex(
        (_, unit) => groups[`unit${unit}`] !== undefined
      );
      const [, unit, times] = termUnits[at] ?? [];
      if (unit === undefined || times === undefined || !(said > 0)) {
        return [];
      }
      const count = said * times;
      return [
        [
          termKey(count, unit),
          { said, ends: (from: string) => endOf[unit](from, count * way) },
        ] as const,
      ];
    })
  );
/** How many days that month has. */
const daysOf = (ofYear: number, year: string) =>
  new Date(Date.UTC(Number(year), ofYear, 0)).getUTCDate();
/** The ISO day of `date`, in the year nearest to the day `today` where it says none: none for a day no month has, or one too far off to count from. */
const isoOf = (
  { day, month: ofYear, year }: Dated,
  today: string
): string[] => {
  const near = Number(today.slice(0, 4));
  return (
    (year === undefined ? [near - 1, near, near + 1] : [Number(year)])
      .map((each) => new Date(Date.UTC(each, ofYear - 1, day ?? 0, 12)))
      .filter(
        (each) => each.getUTCDate() === day && each.getUTCMonth() === ofYear - 1
      )
      .map((each) => each.toISOString().slice(0, 10))
      // Past the year 9999 an ISO day is written longer, and `addWorkingDays` never ends.
      .filter((each) => /^(?:19|20)/u.test(each))
      .toSorted(
        (one, other) =>
          Math.abs(daysBetween(today, one)) -
          Math.abs(daysBetween(today, other))
      )
      .slice(0, 1)
  );
};

/** Finds a day's date close behind or before any of its `names`. */
const besideDate = (names: string) => {
  const words = String.raw`(?:[\s,(\p{Pd}]+\p{L}+){0,4}[\s,(\p{Pd}]+`;
  return {
    before: new RegExp(String.raw`(?<!\p{L})${names}${words}$`, "iu"),
    after: new RegExp(
      String.raw`^(?:,?\s(?:de\s)?\d{4})?${words}${names}(?!\p{L})`,
      "iu"
    ),
  };
};
/** What a reply calls the days after today, and never a morning: "am Morgen", "por la mañana". */
const nextDays = [
  String.raw`(?<!(?:after|pasado|après|guten|goede|jeden|diesen|heute|am|la|una|esta|cada)[\s-])(?:tomorrow|morgen(?:ochtend|middag|avond)?|mañana|demain)`,
  String.raw`(?:day\safter\stomorrow|overmorgen|übermorgen|pasado\smañana|après[\s-]demain)`,
].map(besideDate);
/** The days of the week, Sunday first. One that has a date of its own is that day alone, not each: "Thursday 28 January". */
const weekdays = [
  "sunday|sonntag|zondag|domingo|dimanche",
  "monday|montag|maandag|lunes|lundi",
  "tuesday|dienstag|dinsdag|martes|mardi",
  "wednesday|mittwoch|woensdag|miércoles|mercredi",
  "thursday|donnerstag|donderdag|jueves|jeudi",
  "friday|freitag|vrijdag|viernes|vendredi",
  "saturday|samstag|zaterdag|sábado|samedi",
].map((days) => {
  const names = `(?:${days})`;
  return {
    ...besideDate(names),
    each: new RegExp(
      String.raw`(?<!\p{L})${names}s?(?!\p{L}|,?\s(?:(?:den|de|el|le)\s)?(?:\d|${month}))`,
      "iu"
    ),
  };
});
/**
 * The ISO days after `today` that `text` names as such beside their date:
 * "tomorrow, Wednesday 13 January", and "Thursday 14 January" where one of
 * the `pieces` it cites says "delivered on Thursday".
 */
const nextDaysIn = (
  text: string,
  facts: readonly Fact[],
  pieces: readonly string[],
  today: string
): string[] => {
  const read = seen(text);
  return [1, 2, 3, 4, 5, 6, 7].flatMap((ahead) => {
    const next = addDays(today, ahead);
    const weekday = weekdays[new Date(`${next}T12:00:00Z`).getUTCDay()];
    const names = [
      nextDays[ahead - 1],
      pieces.some((piece) => weekday?.each.test(seen(piece)) === true)
        ? weekday
        : undefined,
    ].filter((name) => name !== undefined);
    // However often the draft says it, it is looked for once.
    const dates = new Set(
      facts.flatMap(({ date, shown }) =>
        names.length > 0 &&
        date !== undefined &&
        isoOf(date, today).includes(next)
          ? [shown]
          : []
      )
    );
    const isCalled = [...dates].some((date) =>
      read
        .split(date)
        .some((piece, part, { length }) =>
          names.some(
            ({ before, after }) =>
              (part < length - 1 && before.test(piece)) ||
              (part > 0 && after.test(piece))
          )
        )
    );
    return isCalled ? [next] : [];
  });
};

/** Up to eight words between "ik heb" and what was done: Dutch and German put them there, and a "not" too. */
const between = String.raw`(?:[\s,]+(?!(?:niet|nooit|geen|nicht|nie|kein\p{L}{0,2})(?!\p{L}))[\p{L}\p{N}'’€$£%.-]+){0,8}?`;
/** "I refunded you", in five languages: a teammate only writes, so it did nothing of the kind. */
const saysDone = new RegExp(
  [
    String.raw`(?:I|we)(?:['’]ve| have)?(?:\s+(?:just|already|now|also|successfully|fully)){0,2}\s+(?:refunded|credited|issued|processed|paid|sent|shipped|emailed|booked|scheduled|cancell?ed|changed|updated|added|ordered|reserved|registered|transferred|moved|created|fixed|arranged)`,
    String.raw`(?:ik heb|heb ik|we hebben|wij hebben|hebben we|hebben wij)${between}[\s,]+(?:terugbetaald|teruggestort|teruggeboekt|betaald|overgemaakt|verstuurd|verzonden|opgestuurd|gestuurd|gemaild|opgezegd|geboekt|ingepland|geannuleerd|gewijzigd|aangepast|toegevoegd|besteld|gereserveerd|ingeschreven|verplaatst|geregeld|aangemaakt)`,
    String.raw`(?:ich habe|habe ich|wir haben|haben wir)${between}[\s,]+(?:erstattet|zurückerstattet|zurückgezahlt|bezahlt|überwiesen|gesendet|versendet|geschickt|verschickt|gekündigt|gebucht|eingeplant|storniert|geändert|angepasst|hinzugefügt|bestellt|reserviert|angemeldet|verschoben|erledigt|angelegt)`,
    String.raw`(?<!(?<!\p{L})(?:no|nunca|tampoco)(?:\s+(?:me|te|se|nos|os|l[aeo]s?)){0,2}\s+)(?:he|hemos)\s+(?:devuelto|reembolsado|pagado|transferido|enviado|reservado|programado|cancelado|cambiado|modificado|añadido|pedido|registrado|movido|arreglado|creado)`,
    String.raw`(?:j['’]ai|nous avons)(?:\s+(?:déjà|bien|aussi))?\s+(?:remboursé|payé|viré|envoyé|réservé|planifié|annulé|changé|modifié|ajouté|commandé|inscrit|déplacé|réglé|créé)`,
  ]
    .map((language) => String.raw`(?<!\p{L})(?:${language})(?!\p{L})`)
    .join("|"),
  "giu"
);

const deedOf = (said: string): string | undefined => {
  const word = said.split(/\s/u).at(-1)?.toLowerCase();
  return word === "cancelled" ? "canceled" : word;
};

/** The sentences of `text` that say so, each with its word for what was done. */
const claimsIn = (text: string) =>
  seen(text)
    .split(/(?<=[.!?])\s+|\n+/u)
    .flatMap((sentence) =>
      [...sentence.matchAll(saysDone)].map(([said]) => ({
        sentence,
        deed: deedOf(said),
      }))
    );

/**
 * Asks whether it was done, or makes it a condition: that says of nothing that
 * it was. Many leave out the question mark, so a sentence that opens with "have
 * we" is one too. In Dutch and German "whether we" puts the verb last, which
 * `saysDone` doesn't read as done.
 */
const unsaid = new RegExp(
  [
    // Not the one in a link.
    String.raw`\?(?![\p{L}\p{N}])`,
    String.raw`(?<!\p{L})have (?:I|we)(?!\p{L})`,
    String.raw`(?:^|[,:])[^\p{L},:]*(?:heb ik|hebben we|hebben wij|habe ich|haben wir)(?!\p{L})`,
    String.raw`(?<!\p{L})(?:if|whether|when|once|as soon as|until|unless|als|zodra|si|si ya|cuando|quand|dès que)\s+(?:I|we|ik|wij|he|hemos|j['’]ai|nous)(?!\p{L})`,
  ].join("|"),
  "iu"
);

/** The dates among `facts` that name their day. */
const datesOf = (facts: readonly Fact[]): Dated[] =>
  facts.flatMap(({ date }) => (date?.day === undefined ? [] : [date]));
/** The days `text` names with their month: "14 days" and "2 desks" are none. */
const daysIn = (text: string): string[] =>
  factsOf(text).flatMap(({ date }) =>
    date?.day === undefined ? [] : [`${date.day}/${date.month}`]
  );

/** More amounts and days than this in one piece make it a list. */
const listed = 10;

/** What the writer of a draft was given, by whose word it is. */
export interface Given {
  /** The company's own: its evidence, the playbook, what a person asked for and the files they added to a draft. */
  ours: readonly string[];
  /**
   * The pieces of it that the reply says it rests on. What follows from those
   * can be reckoned with, though the reply doesn't name each amount or day.
   */
  cited?: readonly string[];
  /** What in it its reviewers said of the reply, such as "30 euros off". */
  remarks?: readonly string[];
  /** What was sent to it: the mail it answers. */
  mail: readonly string[];
  /** The files that came with that mail, by the same word. No sum is reckoned with what only they say: a list of any length holds every number, and then any sum would add up. */
  files?: readonly string[];
  /** Evidence somebody outside the company may have written. */
  outside: readonly string[];
  /** Older mails with the reader. What only they say is marked: it may have changed, and somebody else may use that address now. */
  older?: readonly string[];
  /** What an app of the company's says of the reader: its own word, but a customer, or whoever used their address, may have typed some of it. */
  app?: readonly string[];
  /** What the reply is written around, such as its reader and the times it offers: it may name that, which is no price and proves nothing it says was done. */
  around?: readonly string[];
  /** The day it is written, in words with its year. It may be named as what is around it, and a term of the company's can begin on it. */
  today?: string;
  /** Takes only what stands there: nothing that follows from it, such as a sum or the day a term ends. */
  exact?: boolean;
}

/**
 * What a reply may not take from the mail or an app alone: where to pay or
 * click, and what comes off. A date, an amount or a number of the customer's
 * own is in nearly every good reply ("the 300 euros you ask for"), so naming
 * those would teach a person to skip the line.
 */
const theirsAlone = new Set<Fact["kind"]>(["link", "account", "percent"]);

/** The figures, links and accounts in `after` that none of `before` has. */
export const addedIn = (
  before: readonly string[],
  after: readonly string[]
): string[] => {
  const known = knownIn(before);
  return [
    ...new Set(
      after
        .flatMap(factsOf)
        .flatMap((fact) => (inKnown(fact, known) ? [] : [fact.shown]))
    ),
  ];
};

/**
 * A day as somebody asks about it, where `daysIn` reads none: "9/12" or
 * "9-12", with the day first or last, "am 9.12.", "the 9th", "de 9e", "am 9.",
 * "el 9", "le 9". Never a
 * count, as in "9 desks".
 */
const saidDay =
  /(?<![\p{L}\d]|\d[.,/-])(?:(?<one>\d{1,2})(?:[/-](?<other>\d{1,2})|\.\d{1,2}\.)|(?<nth>\d{1,2})(?:st|nd|rd|th|e|den?)(?!\p{L})|(?:am|vom|zum)\s(?<german>\d{1,2})\.|(?:el|el día|le)\s(?<alone>\d{1,2})(?!\s?[%\p{Sc}]))(?![/-]?\d|[.,]\d)/giu;
const daysAskedIn = (text: string): string[] => [
  ...daysIn(text),
  ...[...seen(text).matchAll(saidDay)].flatMap(({ groups = {} }) =>
    Object.values(groups).flatMap((day) =>
      day === undefined ? [] : [numberKey(day)]
    )
  ),
];

/** What in `draft` its writer wasn't given by the company, each once, as it stands there. */
export const unfoundedIn = (
  draft: string,
  {
    ours,
    cited = [],
    remarks = [],
    mail,
    files = [],
    outside,
    older = [],
    app = [],
    around = [],
    today = "",
    exact = false,
  }: Given
): Note[] => {
  const facts = factsOf(draft);
  const company = knownIn(ours);
  const withApp = knownIn([...ours, ...app]);
  const isOwn = (fact: Fact) =>
    inKnown(fact, theirsAlone.has(fact.kind) ? company : withApp);
  const theirs = knownIn([...mail, ...files, ...app]);
  const others = knownIn(outside);
  const inOlder = knownIn(older);
  const nameable = knownIn([...around, today]);
  const mailed = mail.flatMap(factsOf);
  const given = [...ours, ...app].flatMap(factsOf);
  const ourParts = new Set(ours.flatMap(partsIn));
  // Not a list: with many amounts or days, any figure follows from some.
  const pieces = cited.filter(
    (text) =>
      factsOf(text).filter(
        ({ kind, date }) => kind === "money" || date !== undefined
      ).length <= listed
  );
  const sums = new Set<Fact>();
  const amounts = amountsIn([draft]);
  const ourTaxRates = taxesOn(ours);
  for (const [unit, money] of Map.groupBy(
    facts.filter((fact) => fact.kind === "money"),
    unitOf
  )) {
    const same = (fact: Fact) => fact.kind === "money" && unitOf(fact) === unit;
    const pricesIn = (items: Fact[]) => valuesOf(["money"], items.filter(same));
    const parts = {
      prices: pricesIn([...facts, ...mailed].filter(isOwn)),
      cited: pricesIn(pieces.flatMap(factsOf)),
      shares: [
        ...valuesOf(["percent"], facts.filter(isOwn)),
        ...new Set([
          ...partsIn(draft).filter((share) => ourParts.has(share)),
          ...pieces.flatMap(partsIn),
        ]),
      ],
      counts: [
        ...countsIn([draft, ...mail]),
        // "€84 a month, so €1,008 a year".
        ...(saysYear.test(draft) ? [12] : []),
      ],
      all: pricesIn(given),
      off: remarks.flatMap((remark) => takenOffIn(remark, unit)),
    };
    // A price the mail names too can be the customer's word for it.
    const claimed = pricesIn(mailed);
    const unitAmounts = amounts.filter(({ fact }) => same(fact));
    const { totals, untaxed: untaxedTotals } = totalsIn(
      unitAmounts,
      ours,
      ourTaxRates,
      parts.shares,
      (fact) => isOwn(fact) && !claimed.includes(fact.value ?? 0)
    );
    const amountAt = (fact: Fact, index: number) =>
      unitAmounts[index]?.fact.shown === fact.shown
        ? unitAmounts[index]
        : unitAmounts.find(({ fact: other }) => other.shown === fact.shown);
    // Fallback arithmetic never adds tax, so it cannot justify an "included" total
    // when company prices exclude tax.
    const allowsUntaxed = (entry: (typeof unitAmounts)[number] | undefined) =>
      ourTaxRates.length === 0 || entry?.tax !== "included";
    // A total can be the basis of another calculation in the same currency.
    // Already taxed sums cannot have an untaxed price added to them.
    const extra = money.flatMap((fact, index) => {
      const { value } = fact;
      return value !== undefined &&
        ((allowsUntaxed(amountAt(fact, index)) && addsUp(value, parts)) ||
          untaxedTotals.includes(value))
        ? [value]
        : [];
    });
    parts.prices.push(...new Set(extra));
    for (const [index, fact] of money.entries()) {
      const entry = amountAt(fact, index);
      if (
        fact.value !== undefined &&
        ((entry !== undefined && totals.has(entry)) ||
          (allowsUntaxed(entry) && addsUp(fact.value, parts)))
      ) {
        sums.add(fact);
      }
    }
  }
  const isSum = (fact: Fact) => sums.has(fact);
  // The days on which a term of the company's ends, from today or a day of the
  // company's that the reply names: "within 30 days, so by 11 February", and
  // "by 11 February" alone, as a short reply has it. Never from any day the
  // company has: with much evidence, nearly every day ends some term. Nor from
  // a day somebody else says, in the mail or in the reply itself, or by a term
  // that stands in an app alone: a customer can have typed that. Back only by
  // what the company says to be before something ("10 days ahead"), as by any
  // term there would be a day for most that a model can make up. That may be
  // before a day of the customer's own: "your course of 15 January". A day only
  // the pieces the reply cites have counts for a term the reply names: "within
  // 14 days of leaving, so by 7 April".
  const ourTerms = new Map(ours.flatMap((text) => [...termsIn(text)]));
  const ourTermsAhead = new Map(
    ours.flatMap((text) => [...termsIn(text, termAhead, -1)])
  );
  const saidTerms = termsIn(draft);
  const isNamed = (said: Dated) =>
    facts.some(
      ({ date }) =>
        date?.day === said.day &&
        date?.month === said.month &&
        (date.year ?? said.year) === (said.year ?? date.year)
    );
  const ends = new Set(
    factsOf(today)
      .flatMap(({ date }) => (date?.year === undefined ? [] : isoOf(date, "")))
      .slice(0, 1)
      .flatMap((day) => {
        const next = nextDaysIn(draft, facts, pieces, day);
        const isoIn = (dates: readonly Dated[]) =>
          dates.flatMap((date) => isoOf(date, day));
        const namedIn = (said: readonly Fact[]) =>
          isoIn(datesOf(said).filter(isNamed));
        const cites = isoIn(datesOf(pieces.flatMap(factsOf)));
        const from = new Set([day, ...next, ...namedIn(given)]);
        const before = new Set(namedIn([...given, ...mailed]));
        return [
          ...next,
          ...[...ourTerms].flatMap(([key, { ends: endsFrom }]) =>
            [
              ...from,
              ...(saidTerms.has(key) && !ourTermsAhead.has(key) ? cites : []),
            ].map(endsFrom)
          ),
          ...[...ourTermsAhead].flatMap(([key, { ends: began }]) =>
            [...before, ...(saidTerms.has(key) ? cites : [])].map(began)
          ),
        ];
      })
  );
  const ourDates = given.flatMap(({ date }) =>
    date?.year === undefined ? [] : [date]
  );
  /** Whether one of the company's months or years ends then, counted from a day of its own: "under guarantee until November 2028". */
  const isLastOf = ({ day, month: ofYear, year }: Dated) =>
    year !== undefined &&
    ourDates.some(
      (from) =>
        (day === undefined ||
          // From 31 January a month ends on the last of February.
          (from.day !== undefined &&
            day === Math.min(from.day, daysOf(ofYear, year)))) &&
        ourTerms.has(
          termKey(
            (Number(year) - Number(from.year)) * 12 + ofYear - from.month,
            "month"
          )
        )
    );
  const isEnd = (date: Dated) =>
    isLastOf(date) ||
    [...ends].some((end) =>
      date.day === undefined
        ? end.startsWith(`${date.year}-${String(date.month).padStart(2, "0")}-`)
        : isoOf(date, end).includes(end)
    );
  // A term of the company's that the reply names, counted from a day only the
  // mail gives: "it came on 14 December", so 30 days end on 13 January. Right
  // if that day is, which its reviewer is asked about (`counted`).
  const countedFrom = (date: Dated): string | undefined => {
    const [day] = factsOf(today).flatMap(({ date: now }) =>
      now?.year === undefined ? [] : isoOf(now, "")
    );
    if (day === undefined || date.day === undefined) {
      return undefined;
    }
    const terms = [...ourTerms].filter(
      ([key]) => saidTerms.has(key) && !ourTermsAhead.has(key)
    );
    return mailed.find(({ date: from }) => {
      const starts = from?.day === undefined ? [] : isoOf(from, day);
      return starts.some((start) =>
        terms.some(([, { ends: endsFrom }]) => {
          const end = endsFrom(start);
          return isoOf(date, end).includes(end);
        })
      );
    })?.shown;
  };
  // "620 euros now and the other 620 within 30 days": the second is the first
  // again, unless the reply counts days or months by that number.
  const again = new Set(facts.filter(isSum).map(({ key }) => key));
  for (const { said } of saidTerms.values()) {
    again.delete(String(said));
  }
  const whyNot = (fact: Fact): Note["why"] | null => {
    const { kind, key, date } = fact;
    if (
      isOwn(fact) ||
      // The day of the month is no price.
      (kind !== "money" && inKnown(fact, nameable)) ||
      (!exact &&
        (isSum(fact) ||
          (kind === "other" && date === undefined && again.has(key)) ||
          (date !== undefined && isEnd(date))))
    ) {
      return null;
    }
    if (inKnown(fact, theirs)) {
      return theirsAlone.has(kind) ? "outsider" : null;
    }
    if (inKnown(fact, others)) {
      return "outsider";
    }
    return inKnown(fact, inOlder) ? "older" : "nowhere";
  };
  const found = facts.flatMap((fact): Note[] => {
    const why = whyNot(fact);
    const from =
      why === "nowhere" && !exact && fact.date !== undefined
        ? countedFrom(fact.date)
        : undefined;
    if (from !== undefined) {
      // Its year is told with its day, unless only the year is new.
      const isTold = facts.some(
        (other) =>
          other !== fact && other.date === fact.date && whyNot(other) !== null
      );
      return isTold && fact.shown === fact.date?.year
        ? []
        : [{ why: "counted", shown: fact.shown, from }];
    }
    return why === null ? [] : [{ why, shown: fact.shown }];
  });
  // A sentence that names a day or a number of the company's tells what the
  // evidence says ("We sent it on 9 December"). Of an app's, only a day does:
  // an order's number, price and counts stand in its record whatever was done.
  // What the mail, its files or an older one name proves nothing, nor does an
  // amount, or a small number that is no day: a price list has the one, and
  // "within 14 days" the other. Where the company itself says that the same was
  // done ("Tell her I refunded the €45"), all but that small number does count.
  const asked = knownIn([...mail, ...files, ...older]);
  // Only actual dates in those count as asked days, not
  // quantities or times. One without its month asks about that day of any.
  const askedDays = new Set([...mail, ...files, ...older].flatMap(daysAskedIn));
  const days = new Set([...ours, ...app].flatMap(daysIn));
  const provesDay = (day: string) =>
    days.has(day) &&
    ![day, ...day.split("/", 1)].some((each) => askedDays.has(each));
  const proves = (fact: Fact) =>
    fact.kind !== "money" &&
    fact.kind !== "percent" &&
    inKnown(fact, company) &&
    !inKnown(fact, asked);
  const told = ours
    .flatMap(claimsIn)
    .filter(({ sentence }) => !unsaid.test(sentence));
  const claims = claimsIn(draft)
    .filter(({ sentence, deed }) => {
      const same = told
        .filter((each) => each.deed === deed)
        .map((each) => each.sentence);
      const sameDays = new Set(same.flatMap(daysIn));
      const sameFacts = knownIn(same);
      return (
        !daysIn(sentence).some((day) => sameDays.has(day) || provesDay(day)) &&
        !factsOf(sentence).some(
          (fact) =>
            fact.date?.day === undefined &&
            !(fact.kind === "other" && Number(fact.key) <= 31) &&
            (inKnown(fact, sameFacts) ||
              (fact.date === undefined && proves(fact)))
        )
      );
    })
    .map(({ sentence }): Note => ({
      why: "done",
      shown: sentence.trim().replace(/[.!?]$/u, ""),
    }));
  return [
    ...new Map(
      [...found, ...claims].map((each) => [`${each.why} ${each.shown}`, each])
    ).values(),
  ];
};

import { stripIgnorables } from "@grasp-os/shared/chat";
import type { Note } from "@grasp-os/shared/teammates";

import { destination } from "./home-mail-facts.ts";

// Which figures, dates, links and accounts of a reply stand in nothing its
// writer was given. A model that lacks a fact can make one up, or take a
// stranger's word for the company's, and neither shows in the reply. This
// reads what is written, not what is meant: a right number for the wrong
// thing, a claim without a figure and a figure in words all pass. So it
// tells a person where to look, and never decides about a reply.

/** Something a text states. */
interface Fact {
  /** How freely an outsider's word for it can be repeated (`theirsAlone`). */
  kind: "link" | "account" | "money" | "percent" | "other";
  /** The same however it is laid out: "1.250,00", "1,250.00" and "1250". */
  key: string;
  /** The time a bare dot number ("9.00", "16.30") can also mean. */
  asTime?: string;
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
const currency = String.raw`(?:\p{Sc}|(?<!\p{L})(?:${currencyCode}|${currencyWord})(?!\p{L}))`;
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
const inKnown = (
  { key, asTime }: Pick<Fact, "key" | "asTime">,
  known: ReadonlySet<string>
) => known.has(key) || (asTime !== undefined && known.has(asTime));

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
 * only looks like one is told by its length and its check figures.
 */
const ibansIn = (text: string) =>
  [
    ...text.matchAll(
      /(?<![\p{L}\p{N}])(?=(?<run>[a-z]{2}[^\p{L}\p{N}]{0,3}\d{2}(?:[^\p{L}\p{N}]{0,3}[a-z\d]){11,30}))/giu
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
  // "1." and "2)" before the items of a list state nothing.
  [/(?<=^|[.:;!?]\s|\n\s*)\d{1,2}[.)](?=\s+\p{L})/gmu, () => []],
  // French, in pairs: "01.55.50.14.32" begins as a date does.
  [/(?<![\d.-])0\d(?:[.-]\d{2}){4}(?![.-]?\d)/gu, dialled],
  // A day and a year, as a date with its month in words has them too.
  [
    /(?<!\d)(?:(?<year>\d{4})[-/.]\d{1,2}[-/.](?<day>\d{1,2})|(?<first>\d{1,2})(?<mark>[-/.])\d{1,2}\k<mark>(?<last>\d{4}|\d{2}))(?!\d)/gu,
    (_, { year, day, first, last = "" }) => [
      { kind: "other", key: numberKey(day ?? first ?? "") },
      { kind: "other", key: year ?? (last.length === 4 ? last : `20${last}`) },
    ],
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
    for (const { kind, key, asTime, value } of factsOf(text)) {
      known.add(key);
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

/**
 * Whether `sum` is one of `prices` so many times, or two of them together,
 * less one of `shares` or none. All of them stand in the reply beside it, so
 * its reader can follow the sum.
 */
const addsUp = (
  sum: number,
  {
    prices,
    counts,
    shares,
  }: { prices: number[]; counts: number[]; shares: number[] }
): boolean => {
  const cents = Math.round(sum * 100);
  const each = new Set(prices.map((price) => Math.round(price * 100)));
  return prices.some(
    (price) =>
      each.has(cents - Math.round(price * 100)) ||
      [1, ...counts].some((count) =>
        [0, ...shares].some(
          (share) =>
            Math.round(price * count * (1 - share / 100) * 100) === cents
        )
      )
  );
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

/** The months in those languages, in full and as they are cut short. */
const month = ["en", "de", "nl", "es", "fr"]
  .flatMap((language) =>
    (["long", "short"] as const).flatMap((length) => {
      const format = new Intl.DateTimeFormat(language, {
        month: length,
        timeZone: "UTC",
      });
      return Array.from({ length: 12 }, (_, at) =>
        format.format(Date.UTC(2026, at, 1)).replace(".", "")
      );
    })
  )
  .join("|");
/** A day with its month: "14 days" and "2 desks" are none. */
const dated = new RegExp(
  [
    String.raw`(?<!\d)(?<day>\d{1,2})(?:\.|st|nd|rd|th|er)?\s+(?:(?:of|de)\s+)?(?:${month})(?!\p{L})`,
    String.raw`(?<!\p{L})(?:${month})\.?\s+(?<after>\d{1,2})(?!\d)`,
    String.raw`(?<!\d)\d{4}[-/.]\d{1,2}[-/.](?<last>\d{1,2})(?!\d)`,
    String.raw`(?<!\d)(?<first>\d{1,2})(?<mark>[-/.])\d{1,2}\k<mark>\d{2,4}(?!\d)`,
  ].join("|"),
  "giu"
);
const daysIn = (text: string): string[] =>
  [...seen(text).matchAll(dated)].map(({ groups = {} }) =>
    numberKey(groups.day ?? groups.after ?? groups.last ?? groups.first ?? "")
  );

/** What the writer of a draft was given, by whose word it is. */
export interface Given {
  /** The company's own: its evidence, the playbook, what a person asked for and the files they added to a draft. */
  ours: readonly string[];
  /** What was sent to it: the mail it answers. */
  mail: readonly string[];
  /** The files that came with that mail, by the same word. How many is asked for isn't read from them: a list of any length holds every number, and then any sum would add up. */
  files?: readonly string[];
  /** Evidence somebody outside the company may have written. */
  outside: readonly string[];
  /** What an app of the company's says of the reader: its own word, but a customer, or whoever used their address, may have typed some of it. */
  app?: readonly string[];
  /** What the reply is written around, such as the day and its reader: it may name that, which is no price and proves nothing it says was done. */
  around?: readonly string[];
  /** When true, do not allow sums/multiples of given prices (`addsUp`). */
  exact?: boolean;
}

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

/**
 * What a reply may not take from the mail or an app alone: where to pay or
 * click, and what comes off. A date, an amount or a number of the customer's
 * own is in nearly every good reply ("the 300 euros you ask for"), so naming
 * those would teach a person to skip the line.
 */
const theirsAlone = new Set<Fact["kind"]>(["link", "account", "percent"]);

/** The figures, links and accounts in `after` that none of `before` has. */
export const addedIn = (before: readonly string[], after: string): string[] => {
  const known = knownIn(before);
  return [
    ...new Set(
      factsOf(after).flatMap((fact) =>
        inKnown(fact, known) ? [] : [fact.shown]
      )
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
    mail,
    files = [],
    outside,
    app = [],
    around = [],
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
  const nameable = knownIn(around);
  const known = facts.filter(isOwn);
  const parts = {
    prices: valuesOf(["money"], known),
    shares: valuesOf(["percent"], known),
    counts: [
      ...new Set([
        ...valuesOf(
          ["other"],
          // An hour counts nothing.
          [...facts, ...mail.flatMap(factsOf)].filter(
            ({ asTime }) => asTime === undefined
          )
        ),
        ...[draft, ...mail].flatMap(writtenIn),
      ]),
    ].filter((count) => Number.isInteger(count) && count > 1 && count <= 100),
  };
  const whyNot = (fact: Fact): Note["why"] | null => {
    const { kind, value } = fact;
    if (
      isOwn(fact) ||
      // The day of the month is no price.
      (kind !== "money" && inKnown(fact, nameable)) ||
      (!exact &&
        kind === "money" &&
        value !== undefined &&
        addsUp(value, parts))
    ) {
      return null;
    }
    if (inKnown(fact, theirs)) {
      return theirsAlone.has(kind) ? "outsider" : null;
    }
    return inKnown(fact, others) ? "outsider" : "nowhere";
  };
  const found = facts.flatMap((fact): Note[] => {
    const why = whyNot(fact);
    return why === null ? [] : [{ why, shown: fact.shown }];
  });
  // A sentence that names a day or a number of the company's tells what the
  // evidence says ("We sent it on 9 December"). Of an app's, only a day does:
  // an order's number, price and counts stand in its record whatever was done.
  // What the mail or its files name proves nothing, nor does an amount, or a
  // small number that is no day: a price list has the one, and "within 14
  // days" the other. Where the company itself says that the same was done
  // ("Tell her I refunded the €45"), all but that small number does count.
  const asked = knownIn([...mail, ...files]);
  // Only actual dates in the mail or its files count as asked days, not quantities or times.
  const askedDays = new Set([...mail, ...files].flatMap(daysAskedIn));
  const days = new Set([...ours, ...app].flatMap(daysIn));
  const provesDay = (day: string) => days.has(day) && !askedDays.has(day);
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
            !(fact.kind === "other" && Number(fact.key) <= 31) &&
            (inKnown(fact, sameFacts) || proves(fact))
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

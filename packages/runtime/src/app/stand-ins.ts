import type { JsonValue, ValueDescriptor } from "../common/value-descriptor.ts";
import samples from "./stand-ins.json" with { type: "json" };

// Made-up answers for an App's picture (core's app-pictures.ts): what a
// page shows when every read it makes is answered from what the function
// declares it returns, never from any data. Realistic enough that a card
// looks like the App in use: a value is chosen by its declared kind and
// format first, then by its field's name (camelCase, snake_case, English
// or Dutch: `dueDate`, `klant_naam`), from the invented, neutral samples in
// stand-ins.json, and rows differ from each other. The same declaration
// always gives the same answer: every choice is seeded by where the value
// sits (the function's name, the path to the field, the row), never by
// chance or the clock, so an App's picture changes only when its code does.

/** How many rows a list gets, within what it declares. */
const rows = 5;

/** Where made-up dates count back from: a fixed day, never today. */
export const standInNow = Date.UTC(2026, 2, 16, 9, 30);

const day = 86_400_000;

type Category = keyof typeof samples.strings;
type CodeKind = keyof typeof samples.codes;

/** A pattern of `stand-ins.json`, matching whole words of a field's name. */
const wordsOf = (source: string): RegExp =>
  new RegExp(`(?:^| )(?:${source})(?: |$)`, "iu");

const isCategory = (name: string): name is Category =>
  Object.hasOwn(samples.strings, name);

const isCodeKind = (name: string): name is CodeKind =>
  Object.hasOwn(samples.codes, name);

/** Which samples a string field's name asks for, in order of precedence. */
const stringNames = samples.stringNames.flatMap(
  ([source = "", category = ""]) =>
    isCategory(category) ? [{ pattern: wordsOf(source), category }] : []
);

/** Which code a field's name asks for (`INV-1042`), in order of precedence. */
const codeNames = samples.codeNames.flatMap(([source = "", code = ""]) =>
  isCodeKind(code) ? [{ pattern: wordsOf(source), code }] : []
);

/** The range of a number field, by its name: its low, high and decimals. */
const numberNames = samples.numberNames.map(
  ([source, low, high, decimals]) => ({
    pattern: wordsOf(String(source)),
    range: [Number(low), Number(high), Number(decimals)] as const,
  })
);

const dateName = wordsOf(samples.dateNames);

/** A field's name as words, lower case: `dueDate`, `due_date` as `due date`. */
const wordsOfName = (name: string): string =>
  name
    .replaceAll(/(?<lower>[a-z\d])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
    .replaceAll(/[_\-.]+/gu, " ")
    .trim()
    .toLowerCase();

/** A small stable hash of `text`: what a choice is seeded by. */
const hashOf = (text: string): number => {
  let hash = 0;
  for (const letter of text) {
    hash = (hash * 31 + (letter.codePointAt(0) ?? 0)) % 2_147_483_647;
  }
  return hash;
};

/** Where a value sits: what seeds its choices. */
interface Place {
  readonly path: readonly string[];
  readonly row: number;
}

/** The field a value is the value of, as words: the last name on its path. */
const nameOf = ({ path }: Place): string =>
  wordsOfName(path.findLast((part) => part !== "[]") ?? "");

/** A seed for `place`: the same place, the same seed; each row the next. */
const seedOf = ({ path, row }: Place): number =>
  hashOf(path.filter((part) => part !== "[]").join(".")) + row;

/**
 * A number for `place` that jumps about from row to row, unlike its seed:
 * what amounts, counts and dates are drawn from, so a column or a chart of
 * them looks like real figures rather than a sequence.
 */
const noiseOf = ({ path, row }: Place): number =>
  hashOf(`${path.filter((part) => part !== "[]").join(".")}#${String(row)}`);

/**
 * Where in its range a number for `place` lies, from 0 to 1: a start of its
 * field's own, then steps of the golden ratio from row to row, which never
 * fall near one another, so a column's figures differ and a chart drawn
 * from them rises and falls.
 */
const shareOf = ({ path, row }: Place): number =>
  (hashOf(path.filter((part) => part !== "[]").join(".")) / 1000 +
    row * 0.618034) %
  1;

/** One of `list`, by `seed`: consecutive rows never repeat a short list's. */
const pick = <T>(list: readonly T[], seed: number): T | undefined =>
  list.at(seed % list.length);

/** A day `back` days before {@link standInNow}, as `YYYY-MM-DD` or in full. */
const dayBefore = (back: number, whole: boolean): string => {
  const text = new Date(standInNow - back * day).toISOString();
  return whole ? text : text.slice(0, 10);
};

/** `text` held to `min` and `max` code units, as a string's bounds ask. */
const bounded = (text: string, min = 0, max = Infinity): string =>
  (text.length >= min ? text : text.padEnd(min, " x")).slice(0, max);

/** The sample a string named `name` takes, without a format of its own. */
const namedString = (name: string, place: Place, seed: number): string => {
  if (dateName.test(name)) {
    return dayBefore(noiseOf(place) % 28, false);
  }
  const code = codeNames.find(({ pattern }) => pattern.test(name))?.code;
  if (code !== undefined) {
    return `${samples.codes[code]}-${1000 + ((seed * 7) % 900) + place.row}`;
  }
  const category =
    stringNames.find(({ pattern }) => pattern.test(name))?.category ?? "label";
  return pick(samples.strings[category], seed) ?? "";
};

const standInString = (
  descriptor: ValueDescriptor & { kind: "string" },
  place: Place
): string => {
  const seed = seedOf(place);
  if (descriptor.email) {
    const first = pick(samples.strings.firstName, seed) ?? "alex";
    return `${first.toLowerCase()}@example.com`;
  }
  if (descriptor.url === true) {
    return pick(samples.strings.website, seed) ?? "https://example.com";
  }
  if (descriptor.datetime === true || descriptor.date === true) {
    return dayBefore(noiseOf(place) % 28, descriptor.datetime === true);
  }
  if (descriptor.segment === true) {
    return `sample-${(seed % 90) + 10}`;
  }
  return bounded(
    namedString(nameOf(place), place, seed),
    descriptor.min,
    descriptor.max
  );
};

const standInNumber = (
  descriptor: ValueDescriptor & { kind: "number" },
  place: Place
): number => {
  const name = nameOf(place);
  const [low, high, decimals] = numberNames.find(({ pattern }) =>
    pattern.test(name)
  )?.range ?? [
    samples.defaultNumber[0] ?? 0,
    samples.defaultNumber[1] ?? 100,
    samples.defaultNumber[2] ?? 0,
  ];
  const min = Math.max(descriptor.min ?? low, low);
  const max = Math.max(min, Math.min(descriptor.max ?? high, high));
  const share = shareOf(place);
  const places = descriptor.integer ? 0 : decimals;
  const value =
    Math.round((min + (max - min) * share) * 10 ** places) / 10 ** places;
  return Math.min(max, Math.max(min, value));
};

/** An ID of the form a record's takes (a UUIDv7), made up from `seed`. */
const standInId = (seed: number): string =>
  `0190a6b4-0000-7000-8000-${seed.toString(16).padStart(12, "0").slice(-12)}`;

// One case for each kind of value a descriptor may be.
// oxlint-disable-next-line eslint/complexity -- see above
const standInOf = (descriptor: ValueDescriptor, place: Place): JsonValue => {
  const seed = seedOf(place);
  switch (descriptor.kind) {
    case "object": {
      return Object.fromEntries(
        Object.entries(descriptor.fields).map(([key, field]) => [
          key,
          standInOf(field, { path: [...place.path, key], row: place.row }),
        ])
      );
    }
    case "array": {
      const count = Math.max(
        descriptor.min ?? 0,
        Math.min(descriptor.max ?? rows, rows)
      );
      return Array.from({ length: count }, (_, row) =>
        standInOf(descriptor.item, { path: [...place.path, "[]"], row })
      );
    }
    case "record": {
      return Object.fromEntries(
        samples.strings.label
          .slice(0, 3)
          .map((key, row) => [
            key,
            standInOf(descriptor.value, { path: [...place.path, "[]"], row }),
          ])
      );
    }
    case "union": {
      const member = pick(descriptor.members, place.row);
      return member === undefined ? null : standInOf(member, place);
    }
    case "literal": {
      return descriptor.value;
    }
    case "enum": {
      return pick(descriptor.values, place.row) ?? null;
    }
    case "boolean": {
      return place.row % 2 === 0;
    }
    case "null":
    case "json": {
      return null;
    }
    case "number": {
      return standInNumber(descriptor, place);
    }
    case "string": {
      return standInString(descriptor, place);
    }
    case "id": {
      return standInId(seed);
    }
    case "timestamp": {
      return standInNow - (noiseOf(place) % 28) * day;
    }
    case "duration": {
      return ((seed % 8) + 1) * 15 * 60_000;
    }
    case "money": {
      return {
        minorUnits: 2500 + Math.round(shareOf(place) * 480_000),
        currency: "EUR",
      };
    }
    case "file": {
      return { id: `file-${seed % 10_000}` };
    }
    case "person":
    case "model":
    case "template": {
      return `${descriptor.kind}-${seed % 10_000}`;
    }
    case "schedule": {
      return { cron: "0 9 * * 1", timeZone: "Europe/Amsterdam" };
    }
    default: {
      return null;
    }
  }
};

/**
 * The made-up answer of the function called `name`, from what it declares
 * it returns (`returns`, as its manifest holds it): null where it declares
 * nothing. Valid under `returns`, and the same for the same declaration.
 */
export const standInAnswer = (
  name: string,
  returns: ValueDescriptor | null
): JsonValue =>
  returns === null ? null : standInOf(returns, { path: [name], row: 0 });

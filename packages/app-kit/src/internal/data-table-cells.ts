import { currencyDecimals } from "@grasp-os/runtime/app";
import type { ValueDescriptor } from "@grasp-os/runtime/forms";

import type { DataTableText } from "./data-table-text.ts";
import { dayOf, dayText, momentOf, momentText } from "./date-input.ts";

// How a data table's cells show and edit a field: by what the query declares the
// field is (its `returns`, a page of records), never by guessing from the
// value. A moment is a date, a file a file, money an amount in its
// currency; a nullable number is edited as a number and cleared to null.

/**
 * The fields of the records a query of pages answers, by name, read from
 * its declared return: a page (`{ items, hasMore, nextCursor }`), or the
 * union of a page with more and the last one.
 */
export const recordFieldsOf = (
  returns: ValueDescriptor | null
): Readonly<Record<string, ValueDescriptor>> => {
  // A query that declares no `returns` says nothing of its rows' fields.
  if (returns === null) {
    return {};
  }
  const pages = returns.kind === "union" ? returns.members : [returns];
  for (const page of pages) {
    if (page.kind !== "object" || !Object.hasOwn(page.fields, "items")) {
      continue;
    }
    const { items } = page.fields;
    if (items?.kind === "array" && items.item.kind === "object") {
      return items.item.fields;
    }
  }
  return {};
};

/** The page's language, as `Intl` takes it: the browser's when the page says none. */
const localeOf = (language: string): string | undefined =>
  language === "" ? undefined : language;

/** `make`'s formatter for a language and options, made once: a table shows many cells of one kind. */
const keptFormat = <Options, Format>(
  make: (locale: string | undefined, options: Options) => Format
): ((language: string, options: Options) => Format) => {
  const kept = new Map<string, Format>();
  return (language, options) => {
    const key = JSON.stringify([language, options]);
    const format = kept.get(key) ?? make(localeOf(language), options);
    kept.set(key, format);
    return format;
  };
};

const dateFormat = keptFormat(
  (locale, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, options)
);
const numberFormat = keptFormat(
  (locale, options: Intl.NumberFormatOptions) =>
    new Intl.NumberFormat(locale, options)
);

/**
 * A moment as a person reads it: the day, in UTC, for a field that holds
 * days (as a date field keeps them); its date and time where they are
 * otherwise. Never guessed from the value: midnight UTC is a moment too.
 */
const shownMoment = (moment: number, language: string, day: boolean): string =>
  day
    ? dateFormat(language, {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(moment)
    : dateFormat(language, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(moment);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** An amount of money in its currency, from its whole minor units. */
const shownMoney = (value: unknown, language: string): string => {
  if (
    !isRecord(value) ||
    typeof value.currency !== "string" ||
    typeof value.minorUnits !== "number"
  ) {
    return "";
  }
  // Its decimals as ISO 4217 pins them, never as `Intl` guesses them.
  const digits = currencyDecimals(value.currency);
  if (digits === undefined) {
    // A currency the catalog doesn't have: its code and amount as they are.
    return `${value.currency} ${value.minorUnits}`;
  }
  try {
    return numberFormat(language, {
      style: "currency",
      currency: value.currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value.minorUnits / 10 ** digits);
  } catch {
    return `${value.currency} ${value.minorUnits}`;
  }
};

/** A value with nothing declared of it (a field the query doesn't declare). */
const shownUndeclared = (value: unknown, text: DataTableText): string => {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return String(value);
  }
  if (typeof value === "boolean") {
    return value ? text.yes : text.no;
  }
  return "";
};

/** The units a duration is said in, largest first, and how many milliseconds each is. */
const durationUnits = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
  ["second", 1000],
] as const;

/**
 * A duration (whole milliseconds) as a person reads it: its two largest
 * units, `2 hr 30 min`, or milliseconds under a second.
 */
const shownDuration = (ms: number, language: string): string => {
  const parts: string[] = [];
  let rest = Math.abs(ms);
  for (const [unit, size] of durationUnits) {
    const count = Math.floor(rest / size);
    rest -= count * size;
    if (count > 0 && parts.length < 2) {
      parts.push(
        numberFormat(language, {
          style: "unit",
          unit,
          unitDisplay: "short",
        }).format(count)
      );
    }
  }
  if (parts.length === 0) {
    return numberFormat(language, {
      style: "unit",
      unit: "millisecond",
      unitDisplay: "short",
    }).format(ms);
  }
  return parts.join(" ");
};

/**
 * An object's fields as a cell shows them, compactly, each as its own
 * kind shows: `city: Utrecht, country: nl`. Empty fields are left out.
 */
const shownFields = (
  value: unknown,
  fieldOf: (name: string) => ValueDescriptor | undefined,
  text: DataTableText,
  language: string
): string =>
  isRecord(value)
    ? Object.entries(value)
        .map(([name, field]) => [
          name,
          // oxlint-disable-next-line no-use-before-define -- the two recurse into each other
          shownCell(field, fieldOf(name), text, language),
        ])
        .filter(([, shown]) => shown !== "")
        .map(([name, shown]) => `${name}: ${shown}`)
        .join(", ")
    : "";

/** How a cell shows a value of one kind of field: what it is shown with. */
interface Showing {
  readonly descriptor: ValueDescriptor;
  readonly text: DataTableText;
  readonly language: string;
  readonly day: boolean;
}

/** How a cell shows each kind of field, beside text, which shows as it is. */
const showers: Readonly<
  Partial<
    Record<ValueDescriptor["kind"], (value: unknown, how: Showing) => string>
  >
> = {
  timestamp: (value, { language, day }) =>
    typeof value === "number" ? shownMoment(value, language, day) : "",
  boolean: (value, { text }) => (value === true ? text.yes : text.no),
  number: (value, { language }) =>
    typeof value === "number" ? numberFormat(language, {}).format(value) : "",
  money: (value, { language }) => shownMoney(value, language),
  file: (_value, { text }) => text.file,
  duration: (value, { language }) =>
    typeof value === "number" ? shownDuration(value, language) : "",
  schedule: (value) =>
    isRecord(value) &&
    typeof value.cron === "string" &&
    typeof value.timeZone === "string"
      ? `${value.cron} (${value.timeZone})`
      : "",
  object: (value, { descriptor, text, language }) => {
    const fields = descriptor.kind === "object" ? descriptor.fields : {};
    return shownFields(
      value,
      (name) => (Object.hasOwn(fields, name) ? fields[name] : undefined),
      text,
      language
    );
  },
  record: (value, { descriptor, text, language }) =>
    descriptor.kind === "record"
      ? shownFields(value, () => descriptor.value, text, language)
      : "",
  array: (value, { descriptor, text, language }) => {
    if (descriptor.kind !== "array" || !Array.isArray(value)) {
      return "";
    }
    const { item } = descriptor;
    // Objects in a list each read as one, apart from the next.
    const separator =
      item.kind === "object" || item.kind === "record" ? "; " : ", ";
    return (
      value
        // oxlint-disable-next-line no-use-before-define -- each item shows as its own kind does
        .map((each: unknown) => shownCell(each, item, text, language))
        .join(separator)
    );
  },
  literal: (value, { text }) => shownUndeclared(value, text),
  union: (value, { text }) => shownUndeclared(value, text),
  // Any JSON, read as its own kinds: a list's items and an object's fields.
  json: (value, { descriptor, text, language }) => {
    if (Array.isArray(value)) {
      // Objects and lists in a list each read as one, apart from the next.
      const separator = value.some(
        (each: unknown) => isRecord(each) || Array.isArray(each)
      )
        ? "; "
        : ", ";
      return (
        value
          // oxlint-disable-next-line no-use-before-define -- each item shows as its own kind does
          .map((each: unknown) => shownCell(each, descriptor, text, language))
          .join(separator)
      );
    }
    return isRecord(value)
      ? shownFields(value, () => descriptor, text, language)
      : shownUndeclared(value, text);
  },
};

/** A field's value as a cell shows it, by what the query declares of the field. */
export const shownCell = (
  value: unknown,
  descriptor: ValueDescriptor | undefined,
  text: DataTableText,
  language: string,
  day = false
): string => {
  if (value === null || value === undefined) {
    return "";
  }
  if (descriptor === undefined) {
    return shownUndeclared(value, text);
  }
  const show = Object.hasOwn(showers, descriptor.kind)
    ? showers[descriptor.kind]
    : undefined;
  if (show !== undefined) {
    return show(value, { descriptor, text, language, day });
  }
  // Text of any kind: a string, an enum's value, an ID, a reference.
  return typeof value === "string" ? value : "";
};

/** How a cell's field is edited in place, if it can be. */
export type EditorKind =
  | "text"
  | "choice"
  | "number"
  | "boolean"
  | "moment"
  | "day";

/** How each kind of field is edited in place: the others aren't. */
const editors: Readonly<Partial<Record<ValueDescriptor["kind"], EditorKind>>> =
  {
    string: "text",
    enum: "choice",
    number: "number",
    boolean: "boolean",
    timestamp: "moment",
  };

/** How a field `descriptor` declares is edited in place; undefined if it isn't. */
export const editorKindOf = (
  descriptor: ValueDescriptor | undefined,
  day: boolean
): EditorKind | undefined => {
  if (descriptor?.kind === "timestamp" && day) {
    return "day";
  }
  return descriptor !== undefined && Object.hasOwn(editors, descriptor.kind)
    ? editors[descriptor.kind]
    : undefined;
};

/** What an editor's text is to start from, for the value it edits. */
export const draftOf = (value: unknown, kind: EditorKind): string => {
  if (kind === "day") {
    return dayText(value);
  }
  if (kind === "moment") {
    return momentText(value);
  }
  if (typeof value === "number") {
    return String(value);
  }
  return typeof value === "string" ? value : "";
};

/**
 * What the person typed, as the field takes it: the value to save, or the
 * problem to show. Empty is null where the field allows it. `unread` says
 * the input holds something it can't read as its kind (`100e`), which a
 * browser reports as empty text.
 */
export const parsedDraft = (
  draft: string,
  unread: boolean,
  kind: EditorKind,
  descriptor: ValueDescriptor | undefined,
  text: DataTableText
): { readonly value: unknown } | { readonly problem: string } => {
  const nullable = descriptor?.nullable === true;
  if (kind === "text" || kind === "boolean") {
    return { value: draft };
  }
  const unreadable = {
    problem: kind === "number" ? text.notANumber : text.notADate,
  };
  if (unread) {
    return unreadable;
  }
  if (draft.trim() === "") {
    if (nullable) {
      return { value: null };
    }
    // A field that may be left out (or filled in by its default) is,
    // cleared; one that needs a value says so.
    return descriptor !== undefined && descriptor.presence !== "required"
      ? { value: undefined }
      : { problem: text.required };
  }
  if (kind === "choice") {
    return { value: draft };
  }
  let value = Number(draft);
  if (kind === "day") {
    value = dayOf(draft);
  } else if (kind === "moment") {
    value = momentOf(draft);
  }
  return Number.isFinite(value) ? { value } : unreadable;
};

import { dateOfDays, isSheetError } from "@grasp-os/shared/sheet-formulas";
import type { SheetValue } from "@grasp-os/shared/sheet-formulas";
import type { SheetColumn } from "@grasp-os/shared/sheets";

// How a cell of a spreadsheet reads: on the screen in the person's own
// way of writing numbers and dates, and in a CSV file as every program
// reads them.

/** An amount's currency as `locale` writes it; its code where that is no currency. */
const moneyIn = (locale: string, currency: string): Intl.NumberFormat => {
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
    });
  } catch {
    return new Intl.NumberFormat(locale, { minimumFractionDigits: 2 });
  }
};

const numberText = (
  value: number,
  { type, currency }: SheetColumn,
  locale: string
): string => {
  if (type === "date") {
    return (
      dateOfDays(value)?.toLocaleDateString(locale, {
        timeZone: "UTC",
        day: "numeric",
        month: "short",
        year: "numeric",
      }) ?? String(value)
    );
  }
  if (type === "money") {
    return currency === undefined
      ? value.toLocaleString(locale, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })
      : moneyIn(locale, currency).format(value);
  }
  if (type === "percent") {
    return value.toLocaleString(locale, {
      style: "percent",
      maximumFractionDigits: 1,
    });
  }
  // A year or an order's number is no amount: no mark between its thousands.
  return value.toLocaleString(locale, {
    maximumFractionDigits: 6,
    useGrouping: false,
  });
};

/** What a cell shows on the screen, in `locale`. */
export const cellText = (
  value: SheetValue,
  column: SheetColumn,
  locale: string
): string => {
  if (value === null) {
    return "";
  }
  if (isSheetError(value)) {
    return value.error;
  }
  return typeof value === "number"
    ? numberText(value, column, locale)
    : String(value);
};

/** What a program that opens the CSV file would take for a formula. */
const formulaStart = /^(?:[\t\r\n]|\p{Zs}*[=+@\uFF0B\uFF0D\uFF1D\uFF20-])/u;

/**
 * Where a text would say a formula to a program that splits the file at
 * another mark than ours, by ours. That one may not see the quotes round the
 * text either, so a line's end in it starts a cell there too.
 */
const formulaWithin = {
  ",": /(?<=[\t\r\n;])(?=[\p{Zs}"]*[=+@\uFF0B\uFF0D\uFF1D\uFF20-])/gu,
  ";": /(?<=[\t\r\n,])(?=[\p{Zs}"]*[=+@\uFF0B\uFF0D\uFF1D\uFF20-])/gu,
} as const;

/** What stands between two cells. */
type Between = keyof typeof formulaWithin;

/** The mark `locale` writes before a number's decimals. */
const decimalMark = (locale: string): string =>
  new Intl.NumberFormat(locale)
    .formatToParts(1.5)
    .find(({ type }) => type === "decimal")?.value ?? ".";

const csvText = (
  value: SheetValue,
  { type }: SheetColumn,
  decimal: string,
  between: Between
): string => {
  if (value === null) {
    return "";
  }
  if (isSheetError(value)) {
    return value.error;
  }
  if (typeof value === "number" && type === "date") {
    return dateOfDays(value)?.toISOString().slice(0, 10) ?? String(value);
  }
  if (typeof value === "number") {
    return String(value).replace(".", decimal);
  }
  // Only a text can say a formula: a number below zero is a number.
  if (typeof value !== "string") {
    return String(value);
  }
  const safe = value.replaceAll(formulaWithin[between], "'");
  return formulaStart.test(safe) ? `'${safe}` : safe;
};

const csvField = (text: string, between: Between): string =>
  /["\r\n]/u.test(text) || text.includes(between)
    ? `"${text.replaceAll('"', '""')}"`
    : text;

/**
 * One tab as a CSV file, by RFC 4180, its marks read as UTF-8 by Excel too.
 * Where numbers have a decimal comma (`locale`), Excel takes `;` between
 * two cells: with a comma it opens a row as one cell.
 */
export const csvOf = (
  columns: readonly SheetColumn[],
  rows: readonly (readonly SheetValue[])[],
  locale: string
): string => {
  const decimal = decimalMark(locale);
  const between = decimal === "," ? ";" : ",";
  return `\uFEFF${[
    columns.map(({ name }) => csvText(name, { name }, decimal, between)),
    ...rows.map((row) =>
      columns.map((column, at) =>
        csvText(row[at] ?? null, column, decimal, between)
      )
    ),
  ]
    .map(
      (row) => `${row.map((text) => csvField(text, between)).join(between)}\r\n`
    )
    .join("")}`;
};

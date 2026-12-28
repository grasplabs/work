import { formatMeasure, formatScale } from "../../format.ts";

// What a chart's values are in, and how each is written with it.

/** The currency a unit names, by its sign or its code. */
const currencies = new Map([
  ["€", "EUR"],
  ["EUR", "EUR"],
  ["$", "USD"],
  ["USD", "USD"],
  ["£", "GBP"],
  ["GBP", "GBP"],
]);

const currencyOf = (unit: string | undefined): string | undefined =>
  unit === undefined ? undefined : currencies.get(unit);

/** Whether a unit is a rate or a degree, which stands where the figure ends. */
const isRate = (unit: string | undefined): boolean =>
  unit !== undefined && /^[%‰°]/u.test(unit);

/** Whether values in `unit` may be added up: money and counts, never rates or degrees. */
export const addsUp = (unit: string | undefined): boolean => !isRate(unit);

/** The unit when it is a word of its own ("orders"), no sign on the figure. */
export const unitWord = (unit: string | undefined): string | undefined =>
  isRate(unit) || currencyOf(unit) !== undefined ? undefined : unit;

/**
 * A value with the sign its unit puts on it, if any: money as the page's
 * language writes it ("€100", "100 €"), "%" and "°" where the figure ends.
 */
export const withSign = (value: number, unit: string | undefined): string => {
  const figure = formatMeasure(value, currencyOf(unit));
  return isRate(unit) ? `${figure}${unit ?? ""}` : figure;
};

/** A value with its unit: its sign, or its word a space on. */
export const withUnit = (value: number, unit: string | undefined): string => {
  const word = unitWord(unit);
  const figure = withSign(value, unit);
  return word === undefined ? figure : `${figure} ${word}`;
};

/**
 * The round values beside a plot, short ("€40K") unless that would write
 * two of them the same.
 */
export const scaleWords = (
  values: readonly number[],
  unit: string | undefined
): string[] => {
  const short = values.map(
    (value) =>
      `${formatScale(value, currencyOf(unit))}${isRate(unit) ? (unit ?? "") : ""}`
  );
  return new Set(short).size === short.length
    ? short
    : values.map((value) => withSign(value, unit));
};

// What a day or a moment is in a date input's text, and back: one reading
// for the form's fields and the data table's cells.

/**
 * The last day and moment a date input takes, so a year ends at its fourth
 * digit: with room for six, what is typed next goes into the year.
 */
export const lastInput = {
  day: "9999-12-31",
  moment: "9999-12-31T23:59",
} as const;

/** Pads a part of a date to the digits a date input takes. */
const digits = (part: number, length = 2): string =>
  String(part).padStart(length, "0");

/** A moment's calendar day in UTC, as a date input shows it: `2026-11-03`. */
export const dayText = (value: unknown): string => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "";
  }
  const date = new Date(value);
  return `${digits(date.getUTCFullYear(), 4)}-${digits(date.getUTCMonth() + 1)}-${digits(date.getUTCDate())}`;
};

/** A moment in the person's own time zone, as a date-and-time input shows it. */
export const momentText = (value: unknown): string => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "";
  }
  const date = new Date(value);
  return `${digits(date.getFullYear(), 4)}-${digits(date.getMonth() + 1)}-${digits(date.getDate())}T${digits(date.getHours())}:${digits(date.getMinutes())}`;
};

/** The moment the day a date input holds starts, in UTC. */
export const dayOf = (text: string): number => Date.parse(`${text}T00:00:00Z`);

/** The moment a date-and-time input holds, in the person's own time zone: no `Z`. */
export const momentOf = (text: string): number => new Date(text).getTime();

// The times a calendar takes: the time on the clock, and the time zone it
// is in.

const localTimePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/u;

const minutesOnly = "2026-10-26T14:30".length;

/** A local time with its seconds, so that two compare as text. */
export const withSeconds = (localTime: string): string =>
  localTime.length === minutesOnly ? `${localTime}:00` : localTime;

/**
 * Whether `text` is a time on the clock that exists, without an offset:
 * `2026-10-26T14:30`, or with seconds. `Date.parse` moves 30 February on to
 * 2 March, and 24:00 on to the next day, so the time it read must read back
 * the same.
 */
export const isLocalTime = (text: string): boolean => {
  const parsed = Date.parse(`${text}Z`);
  return (
    localTimePattern.test(text) &&
    !Number.isNaN(parsed) &&
    new Date(parsed).toISOString().startsWith(withSeconds(text))
  );
};

/**
 * How an IANA time zone is written, never as an offset. The alphabet keeps
 * it inside the quotes of a header, such as Graph's `Prefer`.
 */
const timeZonePattern = /^[A-Za-z][\w+-]*(?:\/[\w+-]+)*$/u;

/** Whether `text` is an IANA time zone the runtime knows: `Europe/Amsterdam`. */
export const isTimeZone = (text: string): boolean => {
  if (!timeZonePattern.test(text)) {
    return false;
  }
  try {
    // oxlint-disable-next-line no-new -- constructing it is the check
    new Intl.DateTimeFormat("en", { timeZone: text });
    return true;
  } catch {
    return false;
  }
};

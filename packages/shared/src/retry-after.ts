/**
 * An HTTP-date in IMF-fixdate and the obsolete RFC 850 form, which a
 * recipient must accept too (RFC 9110, section 5.6.7), as asctime's.
 */
const httpDates = [
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/u,
  /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), \d{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} \d{2}:\d{2}:\d{2} GMT$/u,
];

/** The asctime form, which names no zone: it is in GMT, as the others. */
const asctimeDate =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?:\d{2}| \d) \d{2}:\d{2}:\d{2} \d{4}$/u;

/**
 * The seconds a `retry-after` header's value asks to wait, none in the
 * past: as seconds, or as the HTTP date to wait until. RFC 9110 has whole
 * seconds, but some providers write a decimal ("2.0"): it is rounded up,
 * so a retry never comes too early. A value that is neither is ignored, as
 * the RFC says; a reader bounds the wait itself.
 */
export const retryAfterSecondsOf = (
  header: string | null
): number | undefined => {
  const value = header?.trim() ?? "";
  if (/^\d+(?:\.\d+)?$/u.test(value)) {
    return Math.ceil(Number(value));
  }
  let date: string;
  if (httpDates.some((form) => form.test(value))) {
    date = value;
  } else if (asctimeDate.test(value)) {
    date = `${value} GMT`;
  } else {
    return undefined;
  }
  const seconds = Math.ceil((Date.parse(date) - Date.now()) / 1000);
  return Number.isNaN(seconds) ? undefined : Math.max(seconds, 0);
};

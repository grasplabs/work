import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { EventTime } from "./chat/held-drafts.ts";

/**
 * A list as the page's language joins it: "a, b and c", "a, b und c".
 * Never glued with ", " in a message, where word order differs.
 */
export const formatList = (items: readonly string[]): string =>
  new Intl.ListFormat(i18n.locale, { type: "conjunction" }).format(items);

/** A date and time as the page's language writes it, such as "3 Oct 2026, 14:05". */
export const formatDateTime = (value: string | number | Date): string =>
  new Intl.DateTimeFormat(i18n.locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));

/**
 * Since when something has been so, as the page's language writes it: the
 * time alone today ("10:42"), the date and time before ("3 Oct 2026, 10:42").
 */
export const formatSince = (
  value: string | number | Date,
  now: Date = new Date()
): string => {
  const at = new Date(value);
  const today = at.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(
    i18n.locale,
    today ? { timeStyle: "short" } : { dateStyle: "medium", timeStyle: "short" }
  ).format(at);
};

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;

/**
 * How long something took, `ms`, in its largest whole unit (seconds,
 * minutes, hours or days), as the page's language says it: `long`
 * ("12 seconds"), or `narrow` for a quiet line ("12s").
 */
export const formatDuration = (
  ms: number,
  unitDisplay: "long" | "narrow" = "long"
): string => {
  const units = [
    { unit: "day", size: dayMs },
    { unit: "hour", size: hourMs },
    { unit: "minute", size: minuteMs },
  ] as const;
  const { unit, size } = units.find(({ size: each }) => ms >= each) ?? {
    unit: "second",
    size: 1000,
  };
  return new Intl.NumberFormat(i18n.locale, {
    style: "unit",
    unit,
    unitDisplay,
  }).format(Math.max(0, Math.floor(ms / size)));
};

/**
 * How long ago `value` was, in its largest whole unit (minutes, hours or
 * days), as the page's language writes it: `short` for a quiet mark at a
 * row's end ("5d"), `long` for a screen reader ("5 days").
 */
export const formatAge = (
  value: string | number | Date,
  now: Date = new Date()
): { short: string; long: string } => {
  const ago = Math.max(0, now.getTime() - new Date(value).getTime());
  let amount = Math.floor(ago / minuteMs);
  let unit = "minute";
  if (ago >= dayMs) {
    amount = Math.floor(ago / dayMs);
    unit = "day";
  } else if (ago >= hourMs) {
    amount = Math.floor(ago / hourMs);
    unit = "hour";
  }
  const say = (unitDisplay: "narrow" | "long") =>
    new Intl.NumberFormat(i18n.locale, {
      style: "unit",
      unit,
      unitDisplay,
    }).format(amount);
  return { short: say("narrow"), long: say("long") };
};

/**
 * A time zone's name as the page's language says it ("Central European
 * Time"), from its IANA name; the IANA name where the browser has none.
 */
export const formatZone = (timeZone: string): string => {
  try {
    return (
      new Intl.DateTimeFormat(i18n.locale, {
        timeZone,
        timeZoneName: "longGeneric",
      })
        .formatToParts(new Date())
        .find((part) => part.type === "timeZoneName")?.value ?? timeZone
    );
  } catch {
    // A zone this browser doesn't know.
    return timeZone;
  }
};

/** A date as the page's language writes it, such as "3 Oct 2026". */
export const formatDate = (value: string | number | Date): string =>
  new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium" }).format(
    new Date(value)
  );

/** The day a time falls on in UTC, as the page's language writes it: "3 Oct 2026". */
export const formatUtcDay = (time: number): string =>
  new Intl.DateTimeFormat(i18n.locale, {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(time);

/**
 * A calendar day kept as an ISO date ("2026-10-03"), as the page's language
 * writes it: the same day wherever the reader is, since the day carries no
 * time to shift. An empty date stays empty.
 */
export const formatDay = (iso: string): string =>
  iso === "" ? iso : formatUtcDay(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`));

/**
 * The number a person typed, its decimals after a point or, in a language
 * that writes them so, a comma: "1.5", "1,5". NaN when it reads as none.
 */
export const typedNumber = (text: string): number => {
  const writesComma = new Intl.NumberFormat(i18n.locale)
    .format(1.5)
    .includes(",");
  return Number(writesComma ? text.replace(",", ".") : text);
};

/** A plain whole number with the page's language's separators: "1,234", "1.234". */
export const formatNumber = (value: number): string =>
  new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 0 }).format(
    value
  );

/** A figure with at most one decimal, with the page's language's separators: "16.8", "16,8". */
export const formatDecimal = (value: number): string =>
  new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 1 }).format(
    value
  );

/**
 * A measured value as it is, to two decimals, or four for one below one:
 * "4,582", "3.75", "0.0125"; in `currency`, with its sign: "€4,582".
 */
export const formatMeasure = (value: number, currency?: string): string =>
  new Intl.NumberFormat(i18n.locale, {
    ...(currency !== undefined && {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
    }),
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.abs(value) < 1 ? 4 : 2,
  }).format(value);

/** A price as a list has it, with the decimals its currency has: "€89.50". */
export const formatPrice = (value: number, currency: string): string =>
  new Intl.NumberFormat(i18n.locale, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
  }).format(value);

/** A count at a glance, as the page's language shortens it: "1.2K", "1,2 Mio.". */
export const formatCompact = (value: number): string =>
  new Intl.NumberFormat(i18n.locale, { notation: "compact" }).format(value);

/**
 * A round value beside a chart, short, to three figures: "500", "12.5K";
 * in `currency`, with its sign: "€40K".
 */
export const formatScale = (value: number, currency?: string): string =>
  new Intl.NumberFormat(i18n.locale, {
    ...(currency !== undefined && {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
    }),
    notation: "compact",
    maximumSignificantDigits: 3,
  }).format(value);

/**
 * 0.42 as "42%", or "42 %" where a language puts a space before it; with
 * `decimals`, so a column of them lines up: "42.0%".
 */
export const formatPercent = (fraction: number, decimals = 0): string =>
  new Intl.NumberFormat(i18n.locale, {
    style: "percent",
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(fraction);

/** A part of a whole to one decimal, "45.0%"; one too small for that as "<0.1%", never as nothing. */
export const formatShare = (fraction: number): string => {
  const least = 0.001;
  const small = fraction > 0 && fraction < least;
  const share = new Intl.NumberFormat(i18n.locale, {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(small ? least : fraction);
  return small ? `<${share}` : share;
};

/** The month of an ISO date or time, "2026-09", as "Sep 2026": in UTC, as recorded. */
export const formatMonth = (iso: string): string => {
  const [year = 1970, month = 1] = iso.slice(0, 7).split("-").map(Number);
  return new Intl.DateTimeFormat(i18n.locale, {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(Date.UTC(year, month - 1, 1));
};

/** A day and month as the page's language writes it, such as "3 Oct": for what is recent. */
export const formatDayMonth = (value: string | number | Date): string =>
  new Intl.DateTimeFormat(i18n.locale, {
    day: "numeric",
    month: "short",
  }).format(new Date(value));

/** An amount in US dollars, to the cent: what the model gateway counts spend in. */
export const formatDollars = (value: number): string =>
  new Intl.NumberFormat(i18n.locale, {
    style: "currency",
    currency: "USD",
  }).format(value);

/** The ISO week number (1 to 53) of a day kept as an ISO date: week 1 holds the year's first Thursday. */
export const isoWeek = (iso: string): number => {
  const day = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  // The Thursday of the same week decides its year.
  day.setUTCDate(day.getUTCDate() + 3 - ((day.getUTCDay() + 6) % 7));
  const newYear = Date.UTC(day.getUTCFullYear(), 0, 1);
  const dayOfYear = Math.round((day.getTime() - newYear) / 86_400_000);
  return 1 + Math.floor(dayOfYear / 7);
};
/** The largest unit `formatBytes` steps up to, and the ones under it. */
const byteUnits = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;
const bytesPerUnit = 1024;

/** A file's size as the page's language writes it: "512 bytes", "1.5 MB". */
export const formatBytes = (bytes: number): string => {
  let value = bytes;
  let unit = 0;
  while (value >= bytesPerUnit && unit < byteUnits.length - 1) {
    value /= bytesPerUnit;
    unit += 1;
  }
  return new Intl.NumberFormat(i18n.locale, {
    style: "unit",
    unit: byteUnits[unit],
    unitDisplay: unit === 0 ? "long" : "short",
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(value);
};

/** A time of day as the page's language writes it, such as "14:05" or "2:05 PM". */
export const formatTime = (value: string | number | Date): string =>
  new Intl.DateTimeFormat(i18n.locale, { timeStyle: "short" }).format(
    new Date(value)
  );

const soonMaxMinutes = 60;

const todayTimeMsg = msg({
  message: "Today, {clockSpan}",
  context: "a meeting's day and time",
});
const tomorrowTimeMsg = msg({
  message: "Tomorrow, {clockSpan}",
  context: "a meeting's day and time",
});
const happeningNowMsg = msg({
  message: "Now",
  context: "a meeting is happening now",
});
const startsInMsg = msg({
  message: "in {minutes} min",
  context: "how soon a meeting starts",
});

/** The viewer's current IANA time zone, if the runtime reports one. */
const viewerTimeZone = (): string | undefined => {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
};

/** Calendar day tuple in either local time or UTC (for wall-clock EventTimes). */
const calendarDayKey = (date: Date, utc: boolean): string =>
  utc
    ? `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}`
    : `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

/** Year of `date` in UTC (for wall-clock times) or local time. */
const yearOf = (date: Date, utc: boolean): number =>
  utc ? date.getUTCFullYear() : date.getFullYear();

/** Seconds of `date` in UTC or local time. */
const secondsOf = (date: Date, utc: boolean): number =>
  utc ? date.getUTCSeconds() : date.getSeconds();

/** Whether either endpoint carries non-zero seconds that should stay visible. */
const hasNonZeroSeconds = (
  start: Date,
  end: Date | null,
  utc: boolean
): boolean =>
  secondsOf(start, utc) !== 0 || (end !== null && secondsOf(end, utc) !== 0);

/** Quiet zone label when `timeZone` differs from the viewer's own, plus any offset. */
const zoneLabelOf = (
  timeZone: string | undefined,
  offset: string | undefined
): string | undefined => {
  const diffZone =
    timeZone !== undefined && timeZone !== viewerTimeZone()
      ? timeZone
      : undefined;
  return offset !== undefined && diffZone !== undefined
    ? `${offset} · ${diffZone}`
    : (diffZone ?? offset);
};

/**
 * Shared calendar range formatter used by Home's meeting cards, Home's event
 * approval cards, and chat's event draft cards. Uses `Intl.DateTimeFormat#formatRange`
 * for locale-idiomatic spans, omits `:00` seconds, omits the year when it matches
 * `now`, and returns `zone` quietly only when it differs from the viewer's own.
 */
const formatEventRange = ({
  start,
  end,
  allDay,
  timeZone,
  offset,
  now,
  utc,
}: {
  start: Date;
  end: Date | null;
  allDay: boolean;
  timeZone?: string | undefined;
  offset?: string | undefined;
  now: Date;
  utc: boolean;
}): { when: string; zone: string | undefined; isToday: boolean } => {
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const zone = zoneLabelOf(timeZone, offset);
  // Compare relative days (Today/Tomorrow) only in the viewer's own zone:
  // for a draft in a different zone or carrying an explicit offset (`zone`
  // defined), keep the event's own calendar date instead of comparing across zones.
  const sameViewerZone = !utc || zone === undefined;
  const startDayKey = calendarDayKey(start, utc);
  const isToday = sameViewerZone && startDayKey === calendarDayKey(now, false);
  const isTomorrow =
    sameViewerZone && startDayKey === calendarDayKey(tomorrow, false);
  const sameDay = end === null || startDayKey === calendarDayKey(end, utc);
  const showYear =
    yearOf(start, utc) !== now.getFullYear() ||
    (end !== null && yearOf(end, utc) !== now.getFullYear());
  const zoneOpt = utc ? { timeZone: "UTC" } : {};
  const yearOpt = showYear ? { year: "numeric" as const } : {};

  if (allDay) {
    const dayFmt = new Intl.DateTimeFormat(i18n.locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      ...yearOpt,
      ...zoneOpt,
    });
    const when =
      end === null || sameDay
        ? dayFmt.format(start)
        : dayFmt.formatRange(start, end);
    return { when, zone, isToday };
  }

  const clockOpt = {
    hour: "numeric" as const,
    minute: "2-digit" as const,
    ...(hasNonZeroSeconds(start, end, utc)
      ? { second: "2-digit" as const }
      : {}),
    ...zoneOpt,
  };

  if (sameDay && (isToday || isTomorrow)) {
    const clockFmt = new Intl.DateTimeFormat(i18n.locale, clockOpt);
    const clockSpan =
      end === null ? clockFmt.format(start) : clockFmt.formatRange(start, end);
    return {
      when: i18n._({
        ...(isToday ? todayTimeMsg : tomorrowTimeMsg),
        values: { clockSpan },
      }),
      zone,
      isToday,
    };
  }

  const rangeFmt = new Intl.DateTimeFormat(i18n.locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...yearOpt,
    ...clockOpt,
  });
  const when =
    end === null ? rangeFmt.format(start) : rangeFmt.formatRange(start, end);
  return { when, zone, isToday };
};

/** Formatted time pieces for a synced calendar meeting (real instants). */
export interface FormattedMeetingTime {
  when: string | null;
  length: string | null;
  proximity: string | null;
  /** True only while the meeting is today (or in progress) and has not ended yet. */
  canJoin: boolean;
}

/**
 * Formats a meeting from synced calendar instants (`startIso`, optional `endIso`)
 * relative to `now` (passed in from `useMinute()`).
 */
export const formatMeetingTime = (
  startIso: string | null,
  endIso: string | null,
  now: Date
): FormattedMeetingTime => {
  if (startIso === null) {
    return { when: null, length: null, proximity: null, canJoin: false };
  }
  const start = new Date(startIso);
  const end = endIso === null ? null : new Date(endIso);
  const durationMs = end === null ? 0 : end.getTime() - start.getTime();
  const length = durationMs > 0 ? formatDuration(durationMs, "narrow") : null;
  const { when, isToday } = formatEventRange({
    start,
    end,
    allDay: false,
    now,
    utc: false,
  });
  const untilStartMs = start.getTime() - now.getTime();
  const inProgress =
    untilStartMs <= 0 && end !== null && now.getTime() < end.getTime();
  const ended = end !== null && now.getTime() >= end.getTime();
  let proximity: string | null = null;
  if (inProgress) {
    proximity = i18n._(happeningNowMsg);
  } else if (untilStartMs > 0 && untilStartMs <= soonMaxMinutes * minuteMs) {
    const minutes = Math.max(1, Math.round(untilStartMs / minuteMs));
    proximity = i18n._({ ...startsInMsg, values: { minutes } });
  }
  return {
    when,
    length,
    proximity,
    canJoin: (isToday || inProgress) && !ended,
  };
};

/**
 * Formats a held calendar-event draft's wall-clock start/end pair using the
 * shared `Intl.DateTimeFormat#formatRange` helper.
 */
export const formatDraftEventTime = (
  from: EventTime,
  to: EventTime,
  allDay: boolean,
  timeZone: string | undefined,
  now: Date
): { when: string; zone: string | undefined } => {
  const { when, zone } = formatEventRange({
    start: from.at,
    end: to.at,
    allDay,
    timeZone,
    offset: from.offset,
    now,
    utc: true,
  });
  return { when, zone };
};

const dueTimePattern =
  /^(?<hour>\d{2}):(?<minute>\d{2})(?::(?<second>\d{2})(?:\.\d+)?)?(?<offset>[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/u;

/**
 * Formats a task's due date (and optional wall-clock time) cleanly in the
 * viewer's locale: omits `:00` seconds and omits the year when it matches `now`.
 */
export const formatDue = (
  due: { day: string; time?: string },
  now: Date
): string => {
  const day = new Date(`${due.day.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(day.getTime())) {
    return due.day;
  }
  const yearOpt =
    day.getUTCFullYear() === now.getFullYear()
      ? {}
      : { year: "numeric" as const };
  if (due.time === undefined) {
    return new Intl.DateTimeFormat(i18n.locale, {
      month: "short",
      day: "numeric",
      ...yearOpt,
      timeZone: "UTC",
    }).format(day);
  }
  const match = dueTimePattern.exec(due.time.trim())?.groups;
  if (match === undefined) {
    return `${formatDay(due.day)} ${due.time}`;
  }
  const at = new Date(day);
  at.setUTCHours(
    Number(match.hour),
    Number(match.minute),
    Number(match.second ?? "0")
  );
  const secondsOpt =
    at.getUTCSeconds() === 0 ? {} : { second: "2-digit" as const };
  const formatted = new Intl.DateTimeFormat(i18n.locale, {
    month: "short",
    day: "numeric",
    ...yearOpt,
    hour: "numeric",
    minute: "2-digit",
    ...secondsOpt,
    timeZone: "UTC",
  }).format(at);
  if (match.offset === undefined) {
    return formatted;
  }
  const offset = /^[Zz]$/u.test(match.offset) ? "UTC" : match.offset;
  return `${formatted} ${offset}`;
};

/** A value as text: text as it is, anything else as JSON. */
export const valueText = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

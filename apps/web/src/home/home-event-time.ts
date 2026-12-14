import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { EventTime } from "../chat/held-drafts.ts";
import { formatDuration } from "../format.ts";

// One shared formatter for calendar event times across Home's meeting cards
// (home-brief-body.tsx) and event approval cards (home-held-write-body.tsx):
// locale's own short clock (no ":00" seconds), en-dash between start and end,
// "Today"/"Tomorrow" or short weekday + date (year only when not this year),
// optional duration, and the time zone only when it differs from the viewer's.

const minuteMs = 60_000;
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
const dayKey = (date: Date, utc: boolean): string =>
  utc
    ? `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}`
    : `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

/** Short weekday + month + day, adding the year only when it differs from `now`. */
const formatCalendarDay = (date: Date, now: Date, utc: boolean): string => {
  const year = utc ? date.getUTCFullYear() : date.getFullYear();
  return new Intl.DateTimeFormat(i18n.locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(year === now.getFullYear() ? {} : { year: "numeric" }),
    ...(utc ? { timeZone: "UTC" } : {}),
  }).format(date);
};

/** Short clock time in the viewer's locale (no ":00" seconds). */
const formatClock = (date: Date, utc: boolean): string =>
  new Intl.DateTimeFormat(i18n.locale, {
    timeStyle: "short",
    ...(utc ? { timeZone: "UTC" } : {}),
  }).format(date);

/** Only keeps explicit seconds when they are non-zero (e.g. 14:00:30). */
const hasNonZeroSeconds = (written: string | undefined): boolean =>
  written !== undefined && !written.endsWith(":00") && /:\d{2}$/u.test(written);

/** Clock string for one end of a held event draft, ignoring trailing ":00" seconds. */
const draftClockOf = (part: EventTime): string =>
  hasNonZeroSeconds(part.written)
    ? (part.written ?? formatClock(part.at, true))
    : formatClock(part.at, true);

/** Formats a single-day or multi-day clock span relative to `now`. */
const formatDayClockSpan = ({
  start,
  end,
  startClock,
  endClock,
  now,
  utc,
}: {
  start: Date;
  end: Date | null;
  startClock: string;
  endClock: string | null;
  now: Date;
  utc: boolean;
}): { when: string; isToday: boolean } => {
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const startDayKey = dayKey(start, utc);
  const isToday = startDayKey === dayKey(now, false);
  const isTomorrow = startDayKey === dayKey(tomorrow, false);
  const sameDay = end === null || startDayKey === dayKey(end, utc);
  const clockSpan =
    endClock === null ? startClock : `${startClock} – ${endClock}`;
  if (!sameDay && end !== null) {
    const startDay = formatCalendarDay(start, now, utc);
    const endDay = formatCalendarDay(end, now, utc);
    return {
      when: `${startDay}, ${startClock} – ${endDay}, ${endClock ?? ""}`,
      isToday,
    };
  }
  if (isToday) {
    return {
      when: i18n._({ ...todayTimeMsg, values: { clockSpan } }),
      isToday: true,
    };
  }
  if (isTomorrow) {
    return {
      when: i18n._({ ...tomorrowTimeMsg, values: { clockSpan } }),
      isToday: false,
    };
  }
  return {
    when: `${formatCalendarDay(start, now, utc)}, ${clockSpan}`,
    isToday: false,
  };
};

/** Formatted time pieces for a synced calendar meeting (real instants). */
export interface FormattedMeetingTime {
  when: string | null;
  length: string | null;
  proximity: string | null;
  isToday: boolean;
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
    return { when: null, length: null, proximity: null, isToday: false };
  }
  const start = new Date(startIso);
  const end = endIso === null ? null : new Date(endIso);
  const startClock = formatClock(start, false);
  const endClock = end === null ? null : formatClock(end, false);
  const durationMs = end === null ? 0 : end.getTime() - start.getTime();
  const length = durationMs > 0 ? formatDuration(durationMs, "narrow") : null;
  const { when, isToday } = formatDayClockSpan({
    start,
    end,
    startClock,
    endClock,
    now,
    utc: false,
  });
  const untilStartMs = start.getTime() - now.getTime();
  const inProgress =
    untilStartMs <= 0 && end !== null && now.getTime() < end.getTime();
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
    isToday: isToday || inProgress,
  };
};

/**
 * Formats a held calendar-event draft's wall-clock start/end pair in the same
 * clean style as meeting cards: locale's short clock without ":00" seconds,
 * en-dash, year omitted when it matches `now`, and `timeZone` returned quietly
 * only when it differs from the viewer's own time zone.
 */
export const formatDraftEventTime = (
  from: EventTime,
  to: EventTime,
  allDay: boolean,
  timeZone: string | undefined,
  now: Date
): { when: string; zone: string | undefined } => {
  const localZone = viewerTimeZone();
  let zone: string | undefined;
  if (timeZone === undefined) {
    zone = from.offset;
  } else if (timeZone !== localZone) {
    zone = timeZone;
  }
  if (allDay) {
    const sameDay = dayKey(from.at, true) === dayKey(to.at, true);
    const startDay = formatCalendarDay(from.at, now, true);
    const when = sameDay
      ? startDay
      : `${startDay} – ${formatCalendarDay(to.at, now, true)}`;
    return { when, zone };
  }
  const { when } = formatDayClockSpan({
    start: from.at,
    end: to.at,
    startClock: draftClockOf(from),
    endClock: draftClockOf(to),
    now,
    utc: true,
  });
  return { when, zone };
};

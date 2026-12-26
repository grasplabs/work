import { routineDays } from "@grasp-os/shared/routines";
import type { Routine, RoutineDays } from "@grasp-os/shared/routines";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { formatZone } from "../format.ts";
import { ownTimeZone, weekdayNames } from "../workflows/schedule.ts";

/** A day of the week, which begins a line, so it begins large. */
const dayName = (
  day: Exclude<RoutineDays, "weekdays" | "daily">,
  length: "long" | "short",
  { locale }: I18n
): string => {
  // Monday first, after the two that aren't one day.
  const name =
    weekdayNames(locale, length)[routineDays.indexOf(day) - 2] ?? day;
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
};

/** The days a routine runs on, as its field names them. */
export const dayText = (days: RoutineDays, i18n: I18n): string => {
  if (days === "weekdays") {
    return i18n._(msg`Weekdays`);
  }
  return days === "daily"
    ? i18n._(msg`Every day`)
    : dayName(days, "long", i18n);
};

const localText = (
  { days, time }: Pick<Routine, "days" | "time">,
  i18n: I18n
): string => {
  if (days === "weekdays") {
    return i18n._(msg`Weekdays at ${time}`);
  }
  if (days === "daily") {
    return i18n._(msg`Daily at ${time}`);
  }
  const day = dayName(days, "short", i18n);
  return i18n._(msg`${day} at ${time}`);
};

/**
 * When a routine runs, in words short enough to stand whole beside its
 * name, with its time zone where that isn't this page's. One not made yet
 * has none: it takes this page's.
 */
export const whenText = (
  routine: Pick<Routine, "days" | "time"> & { timeZone: string | null },
  i18n: I18n
): string => {
  const when = localText(routine, i18n);
  const { timeZone } = routine;
  return timeZone === null || timeZone === ownTimeZone()
    ? when
    : `${when} · ${formatZone(timeZone)}`;
};

const DAY_MS = 86_400_000;
const dayStart = (at: Date): number =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** When a routine asks next, `next`, as a line of its own: the day, by its everyday name if it has one, and the time. */
export const nextDayText = (
  next: Date,
  now: Date,
  { locale }: Pick<I18n, "locale">
): string => {
  const days = Math.round((dayStart(next) - dayStart(now)) / DAY_MS);
  const day =
    days > 1
      ? new Intl.DateTimeFormat(locale, {
          weekday: "long",
          day: "numeric",
          month: "long",
        }).format(next)
      : new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
          days,
          "day"
        );
  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(next);
  return `${day.charAt(0).toLocaleUpperCase(locale)}${day.slice(1)}, ${time}`;
};

/** The day a routine asks next, `next`, as someone at `now` says it: its time is said already. */
export const nextText = (next: Date, now: Date, i18n: I18n): string => {
  const days = Math.round((dayStart(next) - dayStart(now)) / DAY_MS);
  if (days === 0) {
    return i18n._(msg`next today`);
  }
  if (days === 1) {
    return i18n._(msg`next tomorrow`);
  }
  const day = new Intl.DateTimeFormat(i18n.locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(next);
  return i18n._(msg`next ${day}`);
};

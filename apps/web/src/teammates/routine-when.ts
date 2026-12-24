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

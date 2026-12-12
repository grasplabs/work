import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// When something happened or happens, as the workflows pages say it
// beside a row (a workflow's last run, what starts it next, a run in the
// Runs log): "Today 11:20", "Yesterday 15:40" or "Tomorrow 08:00", else
// the day, its date and the time ("Mon 30 Nov, 07:00"), by the reader's
// calendar.

const dayMs = 86_400_000;

/** The start of `day` by the reader's calendar, in milliseconds. */
const midnight = (day: Date): number =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();

/** How many days `date` is from today, by the reader's calendar: -1 yesterday, 1 tomorrow. */
const daysFromToday = (date: Date): number =>
  Math.round((midnight(date) - midnight(new Date())) / dayMs);

/** When `at` is, in the short words a row ends in. */
export const whenOf = (at: string, i18n: I18n): string => {
  const date = new Date(at);
  const time = new Intl.DateTimeFormat(i18n.locale, {
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
  const days = daysFromToday(date);
  if (days === 0) {
    return i18n._(msg`Today ${time}`);
  }
  if (days === -1) {
    return i18n._(msg`Yesterday ${time}`);
  }
  if (days === 1) {
    return i18n._(msg`Tomorrow ${time}`);
  }
  return new Intl.DateTimeFormat(i18n.locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year:
      date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
};

/** When `at` is, exactly, to the second: what a short time says in full under the pointer. */
export const exactlyWhen = (at: string, locale: string): string =>
  new Intl.DateTimeFormat(locale, {
    dateStyle: "full",
    timeStyle: "medium",
  }).format(new Date(at));

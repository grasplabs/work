import type { CronSchedule } from "@grasp-os/shared/workflows";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { weekOf } from "../agents/schedule-read.ts";
import { formatList, formatZone } from "../format.ts";

// A workflow's schedule as a person sets it: on days of the week, on a day
// of the month or every hour. Core keeps every schedule as five cron fields
// (`scheduleTriggerConfigSchema`); this reads and writes the ones a person
// picks and says them in words. Any other is `custom`: its cron, as typed.

/** How often a schedule comes round. */
export const rhythms = ["week", "month", "hour", "custom"] as const;
export type Rhythm = (typeof rhythms)[number];

/** A schedule as its fields hold it: each rhythm reads the ones it needs. */
export interface ScheduleParts {
  rhythm: Rhythm;
  /** The days of the week, Monday first. */
  days: readonly boolean[];
  /** The day of the month, 1 to 31. */
  monthDay: number;
  /** The time of day, `HH:MM`. */
  time: string;
  /** What a custom schedule's cron is, as typed. */
  cron: string;
}

/** What a schedule starts from: every weekday at nine. */
const firstParts: ScheduleParts = {
  rhythm: "week",
  days: [true, true, true, true, true, false, false],
  monthDay: 1,
  time: "09:00",
  cron: "",
};

export const firstCron = "0 9 * * 1-5";

const hourly = "0 * * * *";
const timePattern = /^(?<hour>[01]\d|2[0-3]):(?<minute>[0-5]\d)$/u;
const monthly =
  /^(?<minute>[0-5]?\d) (?<hour>[01]?\d|2[0-3]) (?<day>[1-9]|[12]\d|3[01]) \* \*$/u;

const timeOf = (hour: number | string, minute: number | string): string =>
  `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

/** `cron` as its fields hold it; undefined for none. */
export const schedulePartsOf = (cron: string): ScheduleParts | undefined => {
  const written = cron.trim().split(/\s+/u).join(" ");
  if (written === "") {
    return undefined;
  }
  if (written === hourly) {
    return { ...firstParts, rhythm: "hour" };
  }
  const week = weekOf(written);
  if (week !== undefined) {
    return {
      ...firstParts,
      days: week.days,
      time: timeOf(week.hour, week.minute),
    };
  }
  const { day, hour, minute } = monthly.exec(written)?.groups ?? {};
  return day === undefined || hour === undefined || minute === undefined
    ? { ...firstParts, rhythm: "custom", cron }
    : {
        ...firstParts,
        rhythm: "month",
        monthDay: Number(day),
        time: timeOf(hour, minute),
      };
};

/** The cron field for `days`, Monday first: `1-5` for every weekday, `*` for all. */
const weekField = (days: readonly boolean[]): string => {
  const on = days.flatMap((each, at) => (each ? [at + 1] : []));
  if (on.length === 7) {
    return "*";
  }
  // Cron counts Sunday as 0; Monday to Friday reads as the range it is.
  return on.join(",") === "1,2,3,4,5"
    ? "1-5"
    : on.map((day) => day % 7).join(",");
};

/** The cron `parts` make; "" while a day or the time is still to be chosen. */
export const cronOfParts = (parts: ScheduleParts): string => {
  if (parts.rhythm === "custom") {
    return parts.cron;
  }
  if (parts.rhythm === "hour") {
    return hourly;
  }
  const { hour, minute } = timePattern.exec(parts.time)?.groups ?? {};
  if (hour === undefined || minute === undefined) {
    return "";
  }
  const at = `${Number(minute)} ${Number(hour)}`;
  if (parts.rhythm === "month") {
    return `${at} ${parts.monthDay} * *`;
  }
  return parts.days.includes(true) ? `${at} * * ${weekField(parts.days)}` : "";
};

/** The days of the week in the page's language, Monday first. */
export const weekdayNames = (
  locale: string,
  width: "narrow" | "short" | "long"
): string[] => {
  const names = new Intl.DateTimeFormat(locale, {
    weekday: width,
    timeZone: "UTC",
  });
  // The first of January 2024 was a Monday.
  return Array.from({ length: 7 }, (_, at) =>
    names.format(new Date(Date.UTC(2024, 0, 1 + at)))
  );
};

/** When a schedule of `parts` comes round, in words. */
const rhythmWords = (parts: ScheduleParts, i18n: I18n): string => {
  const { time, days, monthDay } = parts;
  if (parts.rhythm === "hour") {
    return i18n._(msg`Every hour`);
  }
  if (parts.rhythm === "month") {
    return i18n._(msg`On day ${monthDay} of every month at ${time}`);
  }
  const field = weekField(days);
  if (field === "*") {
    return i18n._(msg`Every day at ${time}`);
  }
  if (field === "1-5") {
    return i18n._(msg`Every weekday at ${time}`);
  }
  const names = weekdayNames(i18n.locale, "long");
  const on = formatList(names.filter((_, at) => days[at] === true));
  return i18n._(msg`Every week on ${on} at ${time}`);
};

/** The person's own time zone, as the browser has it. */
export const ownTimeZone = (): string =>
  Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * A schedule in words, with its time zone where it isn't the reader's own;
 * a custom one by its cron, which is all that says it exactly.
 */
export const scheduleWords = (
  { cron, timeZone: zone }: CronSchedule,
  i18n: I18n
): string => {
  const parts = schedulePartsOf(cron);
  if (parts === undefined || parts.rhythm === "custom") {
    return i18n._(msg`On the schedule ${cron}, in ${zone}`);
  }
  const when = rhythmWords(parts, i18n);
  return zone === ownTimeZone() ? when : `${when} · ${formatZone(zone)}`;
};

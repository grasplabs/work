/**
 * An organization's maintenance window: the weekly hours it takes deploys
 * in, in its own time zone, such as weeknights 22:00 to 02:00 in
 * Europe/Amsterdam, or Sunday 06:00 to 12:00. Outside it the rollout pass
 * passes the organization over (`isAdmissible`, src/rollout/plan.ts) until
 * the window opens: it holds up no one, never fails, and never counts
 * toward a halt. Promotion stays possible at any time.
 *
 * A window opens on each of its days at `from`, local time, and lasts
 * until `to`; a `to` at or before `from` ends the next day. It lasts that
 * many hours whatever the clocks do: on the night they change it ends an
 * hour earlier or later by the local clock. A window that opens at a
 * local time the spring change skips opens an hour later, and stays open
 * its length. One that opens at a local time the autumn change repeats
 * opens once, at the first, and stays open its length: never twice. A
 * window is at least an hour long (`minWindowMs`), so a deploy that waits
 * for it gets a real chance each week. Each opening is
 * the schedule triggers' own cron reading (`nextScheduledRun` in
 * `@grasp-os/shared/workflows`), so time zones are croner's.
 */
import "@tanstack/react-start/server-only";
import { weekdays } from "@grasp-os/shared/deployer/weekdays";
import type { Weekday } from "@grasp-os/shared/deployer/weekdays";
import { isTimeZone, nextScheduledRun } from "@grasp-os/shared/workflows";
import { z } from "zod";

/** Each day as cron numbers it: Sunday 0. */
const cronDay: Readonly<Record<Weekday, number>> = {
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
  sun: 0,
};

/** The shortest a window may be: an hour. */
export const minWindowMs = 60 * 60 * 1000;

/** `clock`, `HH:MM`, in minutes after midnight. */
const minutesOf = (clock: string): number =>
  Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

const minuteMs = 60_000;
const dayMinutes = 24 * 60;

/** How long `window` stays open, in milliseconds: up to a day less a minute. */
export const windowLengthMs = ({
  from,
  to,
}: {
  from: string;
  to: string;
}): number =>
  ((((minutesOf(to) - minutesOf(from)) % dayMinutes) + dayMinutes) %
    dayMinutes) *
  minuteMs;

/** A local time of day, `HH:MM`, 24-hour. */
const clockSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);

/** An organization's maintenance window, as staff set it and the admin stores it. */
export const maintenanceWindowSchema = z
  .object({
    /** The days it opens on, at `from`. */
    days: z.array(z.enum(weekdays)).min(1),
    from: clockSchema,
    /** When it closes: the next day when at or before `from`. */
    to: clockSchema,
    /** The IANA time zone `from` and `to` are read in, such as `Europe/Amsterdam`. */
    timeZone: z.string().refine(isTimeZone, "Not a time zone"),
  })
  .refine(({ from, to }) => from !== to, "A window can't close as it opens")
  .refine(
    (window) => windowLengthMs(window) >= minWindowMs,
    "A window is open at least an hour"
  );
export type MaintenanceWindow = z.infer<typeof maintenanceWindowSchema>;

/** When `window` next opens strictly after `after`; undefined if it never does. */
export const nextWindowOpening = (
  window: MaintenanceWindow,
  after: Date
): Date | undefined => {
  const minutes = minutesOf(window.from);
  const days = [...new Set(window.days.map((day) => cronDay[day]))].join(",");
  return nextScheduledRun(
    {
      cron: `${minutes % 60} ${Math.floor(minutes / 60)} * * ${days}`,
      timeZone: window.timeZone,
    },
    after
  );
};

/**
 * How far before a window's last possible opening the search for it
 * starts: a local time the spring change skips opens an hour later, and
 * croner finds that moved time only when it searches from before the
 * gap, so two hours more than the window's length.
 */
const searchMarginMs = 2 * 60 * 60 * 1000;

/**
 * Whether `window` is open at `now`: one of its openings is at or before
 * `now` and its length isn't over yet, `now` itself included and its
 * closing moment not.
 */
export const isWindowOpen = (window: MaintenanceWindow, now: Date): boolean => {
  const length = windowLengthMs(window);
  let opening = nextWindowOpening(
    window,
    new Date(now.getTime() - length - searchMarginMs)
  );
  while (opening !== undefined && opening.getTime() <= now.getTime()) {
    if (now.getTime() < opening.getTime() + length) {
      return true;
    }
    opening = nextWindowOpening(window, opening);
  }
  return false;
};

/**
 * When `window` closes: the one open at `now`, else the next to open, its
 * length after it opens, as the rollout reads it (`isWindowOpen`): on the
 * night the clocks change, an hour off the closing time staff set.
 * Undefined if it never opens.
 */
export const windowClosing = (
  window: MaintenanceWindow,
  now: Date
): Date | undefined => {
  const length = windowLengthMs(window);
  let opening = nextWindowOpening(
    window,
    new Date(now.getTime() - length - searchMarginMs)
  );
  while (opening !== undefined && opening.getTime() <= now.getTime()) {
    if (now.getTime() < opening.getTime() + length) {
      return new Date(opening.getTime() + length);
    }
    opening = nextWindowOpening(window, opening);
  }
  return opening === undefined
    ? undefined
    : new Date(opening.getTime() + length);
};

/**
 * The window a client's stored `maintenance_window` holds; null for none.
 * Only `maintenanceWindowSchema` writes it, so one it can't read means no
 * window: it never holds a deploy back.
 */
export const windowOf = (stored: string | null): MaintenanceWindow | null => {
  if (stored === null) {
    return null;
  }
  try {
    const parsed = maintenanceWindowSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

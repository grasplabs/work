import { defaultTimeZone, nextScheduledRun } from "@grasp-os/shared/workflows";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { organizationId } from "../auth/membership-sql.ts";
import { organizations } from "../db/core/schema.ts";

// The company's day: a day in the time zone the organization works in,
// from one midnight there to the next. Apart from the organization's
// settings (organization.ts), so what counts by day, the model gateway's
// spend among it, reads the zone without the settings' sign-in code.

/** The time zone the organization works in, as stored. */
export const organizationTimeZone = async (db: D1Database): Promise<string> => {
  const [row] = await drizzle(db)
    .select({ timeZone: organizations.timeZone })
    .from(organizations)
    .where(eq(organizations.id, organizationId));
  return row?.timeZone ?? defaultTimeZone;
};

/** Midnight, each day: read in the company's time zone, where its day begins. */
export const midnight = { cron: "0 0 * * *" };

/**
 * The time zone the company's days are read in: the stored one, or UTC
 * should it no longer be one the runtime knows.
 */
export const companyDayZone = async (db: D1Database): Promise<string> => {
  const stored = await organizationTimeZone(db);
  const known =
    nextScheduledRun({ ...midnight, timeZone: stored }, new Date()) !==
    undefined;
  return known ? stored : defaultTimeZone;
};

/**
 * When the company's day that `now` falls on began: the last midnight in
 * its time zone at or before `now`, in milliseconds since the epoch, and
 * the zone it was read in. Read in UTC should the stored zone no longer
 * be one the runtime knows.
 */
export const startOfCompanyDay = async (
  env: Pick<Env, "DB">,
  now: number = Date.now()
): Promise<{ start: number; timeZone: string }> => {
  const timeZone = await companyDayZone(env.DB);
  // A day is at most 25 hours long, across a change of the clocks.
  const earliest = new Date(now - 26 * 60 * 60 * 1000);
  let start = nextScheduledRun({ ...midnight, timeZone }, earliest);
  if (start === undefined) {
    throw new Error("Midnight always comes");
  }
  for (
    let next = nextScheduledRun({ ...midnight, timeZone }, start);
    next !== undefined && next.getTime() <= now;
    next = nextScheduledRun({ ...midnight, timeZone }, next)
  ) {
    start = next;
  }
  return { start: start.getTime(), timeZone };
};

/**
 * When the company's day that `now` falls on ends: the next midnight in
 * its time zone, in milliseconds since the epoch. Read in UTC should the
 * stored zone no longer be one the runtime knows.
 */
export const endOfCompanyDay = async (
  env: Pick<Env, "DB">,
  now: number = Date.now()
): Promise<number> => {
  const timeZone = await companyDayZone(env.DB);
  const next = nextScheduledRun({ ...midnight, timeZone }, new Date(now));
  if (next === undefined) {
    throw new Error("Midnight always comes");
  }
  return next.getTime();
};

/**
 * When each of the company's days begins after `from` and before `until`:
 * the midnights in its time zone between them, the earliest first, and
 * the zone they were read in. Read in UTC should the stored zone no longer
 * be one the runtime knows. A day the clocks change on is 23 or 25 hours
 * long, so the midnights are found, never counted in 24 hours.
 */
export const companyMidnightsBetween = async (
  db: D1Database,
  from: Date,
  until: Date
): Promise<{ midnights: Date[]; timeZone: string }> => {
  const timeZone = await companyDayZone(db);
  const midnights: Date[] = [];
  for (
    let next = nextScheduledRun({ ...midnight, timeZone }, from);
    next !== undefined && next.getTime() < until.getTime();
    next = nextScheduledRun({ ...midnight, timeZone }, next)
  ) {
    midnights.push(next);
  }
  return { midnights, timeZone };
};

/** Formats `at` as `YYYY-MM-DD` in `timeZone`. */
export const companyDayOf = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);

/** The day of `at` in `timeZone` in words, as a model reads it: "Thursday, 24 December 2026". */
export const dayInWords = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone, dateStyle: "full" }).format(at);

const dayMs = 24 * 60 * 60 * 1000;

/** When the day `date` (`YYYY-MM-DD`) begins in `timeZone`. */
export const dayStart = (date: string, timeZone: string): number => {
  let at = nextScheduledRun(
    { ...midnight, timeZone },
    new Date(Date.parse(date) - dayMs)
  );
  while (at !== undefined && companyDayOf(at, timeZone) < date) {
    at = nextScheduledRun({ ...midnight, timeZone }, at);
  }
  return at?.getTime() ?? Date.parse(date);
};

/** The `count`-th day after `date` (`YYYY-MM-DD`) that isn't in a weekend. Grasp knows no holidays. */
export const workingDayAfter = (date: string, count: number): string => {
  const day = new Date(date);
  for (let left = count; left > 0;) {
    day.setUTCDate(day.getUTCDate() + 1);
    left -= day.getUTCDay() % 6 === 0 ? 0 : 1;
  }
  return day.toISOString().slice(0, 10);
};

/**
 * The start of the organization's today, tomorrow and the day after, in
 * its time zone, around `now`; and the zone.
 */
export const daysAround = async (env: Env, now: Date) => {
  const day = 24 * 60 * 60 * 1000;
  const { midnights, timeZone } = await companyMidnightsBetween(
    env.DB,
    new Date(now.getTime() - 2 * day),
    new Date(now.getTime() + 3 * day)
  );
  const today = midnights.findLast((start) => start <= now);
  const [tomorrow, after] = midnights.filter((start) => start > now);
  if (today === undefined || tomorrow === undefined || after === undefined) {
    throw new Error("The organization's days could not be read");
  }
  return { today, tomorrow, after, timeZone };
};

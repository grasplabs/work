import { addWorkingDays } from "@grasp-os/shared/admin/org-record";
import type { PlanInput } from "@grasp-os/shared/onboarding";

import { dayOnClock } from "../day-on-clock.ts";

// When the links to an interview go out, as whoever sends them sets it: a
// day and an hour for the first teams, and for the teams left out of that
// either a later moment or nothing yet. Pure: the screen that asks is
// send-plan-form.tsx, and what comes of it is the onboarding's plan, which
// core sends by. From the prototype's `lib/send-plan.ts`.

/**
 * Today as core counts it, in UTC: the first day a plan can start, as core
 * refuses one before it. Not the device's day: in a US evening that is
 * still the day before, which core refuses.
 */
export const todayInUtc = (): string => new Date().toISOString().slice(0, 10);

/** The ISO day `days` after `day`. */
const daysAfter = (day: string, days: number): string => {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** The Monday of the week `day` is in, as its working days are shown together; of a weekend, the Monday after. */
export const mondayOf = (day: string): string => {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  if (weekday === 0) {
    return daysAfter(day, 1);
  }
  return daysAfter(day, weekday === 6 ? 2 : 1 - weekday);
};

/** The working days of the week that starts on `monday`. */
export const workingWeek = (monday: string): string[] =>
  [0, 1, 2, 3, 4].map((at) => daysAfter(monday, at));

/** The Monday `weeks` weeks from `monday`. */
export const weeksFrom = (monday: string, weeks: number): string =>
  daysAfter(monday, weeks * 7);

/** How many weeks ahead a plan can be picked: two years, as far as anyone plans. */
const weeksAhead = 104;

/** The weeks the days are offered of: this one, and two years of them after it. */
export const weeksOffered = (
  today: string
): { first: string; last: string } => {
  const first = mondayOf(today);
  return { first, last: weeksFrom(first, weeksAhead) };
};

export interface SendChoice {
  /** The day the first links go out, as an ISO day, and the hour on the sender's own clock, as HH:MM. */
  day: string;
  time: string;
  /** The teams left out of the first links, by id. */
  held: string[];
  /** When those go out: a day and an hour, or none while that is not planned. */
  heldDay: string | null;
  heldTime: string;
}

/** The usual hour: the start of a working day. */
const sendTime = "09:00";

const isoDay = /^\d{4}-\d{2}-\d{2}$/u;
const clockTime = /^\d{2}:\d{2}$/u;

/** What the screen starts from: the next working day at nine, every team. */
export const firstChoice = (today: string): SendChoice => ({
  day: addWorkingDays(today, 1),
  time: sendTime,
  held: [],
  heldDay: null,
  heldTime: sendTime,
});

/** A day and an hour on this device's clock as a moment in time; none when either is not one. */
export const momentOf = (day: string, time: string): string | null => {
  if (!isoDay.test(day) || !clockTime.test(time)) {
    return null;
  }
  const moment = new Date(`${day}T${time}:00`);
  return Number.isNaN(moment.getTime()) ? null : moment.toISOString();
};

/** Whether a choice can be sent: a real moment, and somebody who gets a link. Teams that go later never stand in its way (`inOrder`). */
export const choiceHolds = (choice: SendChoice, teams: string[]): boolean =>
  momentOf(choice.day, choice.time) !== null &&
  (teams.length === 0 || teams.some((team) => !choice.held.includes(team)));

/** The plan a choice makes, for interviews that run `days` days. */
export const planOf = (choice: SendChoice, days: number): PlanInput => {
  const at = momentOf(choice.day, choice.time);
  const later =
    choice.heldDay === null ? null : momentOf(choice.heldDay, choice.heldTime);
  return {
    start: choice.day,
    days,
    ...(at === null ? {} : { at }),
    ...(choice.held.length > 0
      ? {
          later: Object.fromEntries(choice.held.map((team) => [team, later])),
        }
      : {}),
  };
};

/** The hour of a moment on this device's own clock, as HH:MM. */
export const clockOf = (moment: string): string => {
  const at = new Date(moment);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
};

/** The choice a saved plan was made from: what they set before stands. */
export const choiceOfPlan = (plan: {
  start: string;
  at?: string;
  later?: Record<string, string | null>;
}): SendChoice => {
  const held = Object.keys(plan.later ?? {});
  const later =
    held
      .map((team) => plan.later?.[team])
      .find((moment) => moment !== undefined && moment !== null) ?? null;
  return {
    day: plan.start,
    time: plan.at === undefined ? sendTime : clockOf(plan.at),
    held,
    heldDay: later === null ? null : dayOnClock(later),
    heldTime: later === null ? sendTime : clockOf(later),
  };
};

/** `choice` for the `teams` that take part now: one held that no longer does, switched off or gone from the list since, is held no more. */
export const heldAmong = (
  choice: SendChoice,
  teams: readonly string[]
): SendChoice => ({
  ...choice,
  held: choice.held.filter((team) => teams.includes(team)),
});

/**
 * Whether `choice` is the plan `saved` before, as the screen shows it to
 * the `teams` that take part now (`choiceShown`): nothing to save again.
 * So going on past a plan whose first day has passed, untouched, saves
 * nothing core would refuse as in the past, though a team held in it has
 * since stopped taking part.
 */
export const unchangedFrom = (
  choice: SendChoice,
  saved: Parameters<typeof choiceOfPlan>[0] | null,
  teams: readonly string[]
): boolean => {
  if (saved === null) {
    return false;
  }
  const shown = heldAmong(choiceOfPlan(saved), teams);
  const { held } = shown;
  return (
    choice.day === shown.day &&
    choice.time === shown.time &&
    choice.heldDay === shown.heldDay &&
    choice.heldTime === shown.heldTime &&
    choice.held.length === held.length &&
    choice.held.every((team) => held.includes(team))
  );
};

/**
 * What the screen starts from: the choice a saved plan was made from, or
 * the first one, for the `teams` that take part now (`heldAmong`).
 */
export const choiceShown = (
  plan: {
    start: string;
    at?: string;
    later?: Record<string, string | null>;
  } | null,
  today: string,
  teams: readonly string[]
): SendChoice =>
  heldAmong(plan === null ? firstChoice(today) : choiceOfPlan(plan), teams);

/**
 * What the screen starts from where the day of `plan` passed and its links
 * are to be sent again: the next working day, and all else as it was set.
 */
export const choiceAgain = (
  plan: Parameters<typeof choiceOfPlan>[0],
  today: string,
  teams: readonly string[]
): SendChoice => ({
  ...choiceShown(plan, today, teams),
  day: addWorkingDays(today, 1),
});

/**
 * `plan` with no team held back going before the first: one whose own
 * moment would come earlier goes the working day after it, at its hour.
 * Every other team keeps its own moment, or none.
 */
const inOrder = (plan: PlanInput): PlanInput => {
  const { at, later, start } = plan;
  if (at === undefined || later === undefined) {
    return plan;
  }
  return {
    ...plan,
    later: Object.fromEntries(
      Object.entries(later).map(([team, moment]) => [
        team,
        moment !== null && Date.parse(moment) < Date.parse(at)
          ? momentOf(addWorkingDays(start, 1), clockOf(moment))
          : moment,
      ])
    ),
  };
};

/**
 * The plan a choice makes over a plan saved before: what the admin did
 * not change stays as it was. How many days the interviews run is not on
 * the screen, so it stays; the first moment stays while its day and hour
 * do; and while the later day and hour are as the screen showed them, each
 * team held before keeps its own moment. Only one the first day now comes
 * after moves along (`inOrder`).
 */
export const replanOf = (
  choice: SendChoice,
  saved: {
    start: string;
    days: number;
    at?: string;
    later?: Record<string, string | null>;
  } | null,
  usualDays: number
): PlanInput => {
  if (saved === null) {
    return inOrder(planOf(choice, usualDays));
  }
  const plan = planOf(choice, saved.days);
  const shown = choiceOfPlan(saved);
  const sameFirst = choice.day === shown.day && choice.time === shown.time;
  const sameLater =
    choice.heldDay === shown.heldDay && choice.heldTime === shown.heldTime;
  const savedLater = saved.later ?? {};
  return inOrder({
    ...plan,
    ...(sameFirst && saved.at !== undefined ? { at: saved.at } : {}),
    ...(plan.later !== undefined && sameLater
      ? {
          later: Object.fromEntries(
            Object.entries(plan.later).map(([team, moment]) => [
              team,
              Object.hasOwn(savedLater, team)
                ? (savedLater[team] ?? null)
                : moment,
            ])
          ),
        }
      : {}),
  });
};

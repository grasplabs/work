// When a card put off through "Remind me later" comes back, as its menu
// offers it, in the person's own time zone (the browser's): in an hour;
// later today, at the end of the working day, while that is an hour off
// or more; tomorrow morning; and next week, on Monday morning. Core takes
// any time from a minute to thirty days on (`homeItemLimits`). Pure.

/** One way to put a card off: which, and until when. */
export interface SnoozeChoice {
  choice: "inAnHour" | "laterToday" | "tomorrowMorning" | "nextWeek";
  until: Date;
}

const hourMs = 3_600_000;
/** Where the working day ends, and the morning starts, on the local clock. */
const endOfDay = 17;
const morning = 9;

/** `day` days on from `now`'s date, at `hour` on the local clock. */
const at = (now: Date, day: number, hour: number): Date =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, hour);

/** The ways to put a card off from `now`, the soonest first. */
export const snoozeChoices = (now: Date): SnoozeChoice[] => {
  const today = at(now, 0, endOfDay);
  // Monday is 1: the next one after today, a week on from a Monday.
  const toMonday = (8 - now.getDay()) % 7 || 7;
  return [
    { choice: "inAnHour", until: new Date(now.getTime() + hourMs) },
    ...(today.getTime() - now.getTime() >= hourMs
      ? [{ choice: "laterToday" as const, until: today }]
      : []),
    { choice: "tomorrowMorning", until: at(now, 1, morning) },
    { choice: "nextWeek", until: at(now, toMonday, morning) },
  ];
};

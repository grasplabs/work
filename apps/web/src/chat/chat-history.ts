import type { ChatSummary } from "@grasp-os/shared/chat";

// The person's chats as people look back on them (grasplabs/prototype
// `lib/chat-history.ts`): by when each was last used, today, the last
// seven days and earlier, with that time as short as a row has room for.
// Core lists them the most recently used first, and searches what was said
// in them (`chats.search`); a search by title alone reads the words as core
// does (`@grasp-os/shared/chat-search`).

export type ChatPeriod = "today" | "week" | "earlier";

const aDay = 24 * 60 * 60 * 1000;

/** When the day `date` falls on began, here. */
const startOfDay = (date: Date): number =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Whole days between the day `at` fell on and the day `now` falls on, here. */
export const daysAgo = (at: Date, now: Date): number =>
  Math.round((startOfDay(now) - startOfDay(at)) / aDay);

/** The period a chat last used at `lastAt` is in, as of `now`. */
export const periodOf = (lastAt: string, now: Date): ChatPeriod => {
  const days = daysAgo(new Date(lastAt), now);
  if (days <= 0) {
    return "today";
  }
  return days < 7 ? "week" : "earlier";
};

/**
 * The chats by the period they were last used in, each the most recent
 * first, leaving out periods with none.
 */
export const groupChats = (
  chats: readonly ChatSummary[],
  now: Date
): { period: ChatPeriod; chats: ChatSummary[] }[] => {
  const sorted = chats.toSorted((a, b) => b.lastAt.localeCompare(a.lastAt));
  return (["today", "week", "earlier"] as const).flatMap((period) => {
    const inPeriod = sorted.filter(
      (chat) => periodOf(chat.lastAt, now) === period
    );
    return inPeriod.length === 0 ? [] : [{ period, chats: inPeriod }];
  });
};

/**
 * When a chat was last used, as short as a row has room for: the time
 * today, the weekday this week, the date before that.
 */
export const whenShort = (
  lastAt: string,
  now: Date,
  locale: string
): string => {
  const at = new Date(lastAt);
  const period = periodOf(lastAt, now);
  if (period === "today") {
    return new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
    }).format(at);
  }
  if (period === "week") {
    return new Intl.DateTimeFormat(locale, { weekday: "short" }).format(at);
  }
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
  }).format(at);
};

/** A message's local time today, otherwise its age in whole calendar units. */
export const messageTime = (
  iso: string,
  locale: string,
  now = new Date()
): string => {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) {
    return "";
  }
  const days = daysAgo(at, now);
  if (days <= 0) {
    return new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(at);
  }
  // Keep "yesterday" natural and count whole weeks, months and years.
  const age = new Intl.RelativeTimeFormat(locale, {
    numeric: days < 7 ? "auto" : "always",
  });
  if (days < 7) {
    return age.format(-days, "day");
  }
  const months =
    (now.getFullYear() - at.getFullYear()) * 12 +
    now.getMonth() -
    at.getMonth() -
    (now.getDate() < at.getDate() ? 1 : 0);
  if (months < 1) {
    return age.format(-Math.floor(days / 7), "week");
  }
  return months < 12
    ? age.format(-months, "month")
    : age.format(-Math.floor(months / 12), "year");
};

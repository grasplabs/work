import type {
  AccountEvent,
  AdminView,
} from "@grasp-os/shared/admin/admin-view";
import { historyOf } from "@grasp-os/shared/admin/admin-view";
import type { LogEvent } from "@grasp-os/shared/admin/onboarding-admin-record";

/**
 * The log of one organization as one list: what happened at the company, day by day, and when
 * Grasp added it. Each entry says what it is about and who did it, so the list can be narrowed.
 * Pure.
 *
 * The web app's onboarding area shows the log core keeps itself, day by day and as CSV
 * (apps/web/src/onboarding/staff-log.ts), adapted from this.
 */

/** What an entry is about. */
export const LOG_TOPICS = [
  "interviews",
  "agreements",
  "platform",
  "setup",
] as const;
export type LogTopic = (typeof LOG_TOPICS)[number];

/** Who did it: a person at Grasp, the company, someone in their interview, or Grasp by itself. */
export const LOG_ACTORS = ["grasp", "company", "person", "itself"] as const;
export type LogActor = (typeof LOG_ACTORS)[number];

/** What happened: at the company, or Grasp adding it to the admin. The page says it in words. */
export type LogItemEvent = LogEvent | AccountEvent | { kind: "added" };

export interface LogItem {
  key: string;
  /** The day it happened, in UTC (`utcDay`). */
  on: string;
  /** The moment, where that is known; what is only known by its day has none. */
  at: number | null;
  topic: LogTopic;
  actor: LogActor;
  /** The team it is about, by id. */
  team?: string;
  event: LogItemEvent;
}

/**
 * The day a moment falls on, in UTC as its hours and the admin's times
 * are: on the reader's own calendar, an entry near midnight would sit under
 * a day its time doesn't belong to, and the server and the browser would
 * put it under different days.
 */
export const utcDay = (at: number): string =>
  new Date(at).toISOString().slice(0, 10);

const ABOUT: Record<
  LogItemEvent["kind"],
  { topic: LogTopic; actor: LogActor }
> = {
  added: { topic: "setup", actor: "grasp" },
  agreement: { topic: "agreements", actor: "company" },
  joined: { topic: "platform", actor: "company" },
  told: { topic: "interviews", actor: "company" },
  lead: { topic: "interviews", actor: "person" },
  reminded: { topic: "interviews", actor: "itself" },
  talked: { topic: "interviews", actor: "person" },
  go: { topic: "platform", actor: "grasp" },
  closed: { topic: "interviews", actor: "itself" },
};

/**
 * Everything in an organization's log, the newest first; what is only known by its day comes
 * after what has a time that day. `addedAt` is when Grasp added it, null where that isn't known.
 */
export const logItemsOf = (
  view: AdminView,
  addedAt: number | null
): LogItem[] => {
  const added: LogItem[] =
    addedAt === null
      ? []
      : [
          {
            key: "added",
            on: utcDay(addedAt),
            at: addedAt,
            ...ABOUT.added,
            event: { kind: "added" },
          },
        ];
  const company = historyOf(view).map((event, index): LogItem => ({
    key: `company-${index}`,
    on: event.on,
    at: null,
    ...ABOUT[event.kind],
    ...(event.kind === "lead" ? { team: event.team.id } : {}),
    event,
  }));
  // Within a day: what has a time first, then what is only known by its day, in the order the day went.
  return [...added, ...company].toSorted(
    (a, b) => b.on.localeCompare(a.on) || (b.at ?? -1) - (a.at ?? -1)
  );
};

/** How many entries each day has, by who did it: for the days from the first entry to the last, at most the `most` latest. */
export const logDays = (
  items: LogItem[],
  most = 30
): ({ day: string } & Record<LogActor, number>)[] => {
  if (items.length === 0) {
    return [];
  }
  const days = items.map((item) => item.on).toSorted();
  const last = days.at(-1) ?? "";
  const [first = ""] = days;
  const span: string[] = [];
  const at = new Date(`${last}T12:00:00Z`);
  while (span.length < most) {
    const day = at.toISOString().slice(0, 10);
    span.unshift(day);
    if (day <= first) {
      break;
    }
    at.setUTCDate(at.getUTCDate() - 1);
  }
  return span.map((day) => {
    const of = items.filter((item) => item.on === day);
    return {
      day,
      grasp: of.filter((item) => item.actor === "grasp").length,
      company: of.filter((item) => item.actor === "company").length,
      person: of.filter((item) => item.actor === "person").length,
      itself: of.filter((item) => item.actor === "itself").length,
    };
  });
};

/**
 * How many entries each hour of one day has, by who did it: for a log that is one day long. What
 * has no time is left out. Hours are UTC's, as the admin shows times, so a page drawn on the
 * server and again in the reader's browser counts each entry in the same hour.
 */
export const logHours = (
  items: LogItem[]
): ({ hour: number } & Record<LogActor, number>)[] =>
  Array.from({ length: 24 }, (_, hour) => {
    const of = items.filter(
      (item) => item.at !== null && new Date(item.at).getUTCHours() === hour
    );
    return {
      hour,
      grasp: of.filter((item) => item.actor === "grasp").length,
      company: of.filter((item) => item.actor === "company").length,
      person: of.filter((item) => item.actor === "person").length,
      itself: of.filter((item) => item.actor === "itself").length,
    };
  });

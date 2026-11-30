import { shownVisibly } from "@grasp-os/shared/chat";
import { actionShowsSchema } from "@grasp-os/shared/connect";
import type { PendingAction } from "@grasp-os/shared/connect";
import { isRecord } from "@grasp-os/shared/json";

// A held call as the thing it makes, when its tool says it makes one a
// person knows by its look (`ActionDescription.shows`): an email to send,
// an event for a calendar, a task. Each value is read where the tool says
// its input holds it, whatever the vendor names it, never by a name of
// our own: from the exact input approving runs, value for value, never
// reworded, every character nobody sees as an escape (`shownVisibly`).
// `shown` names the input's properties the draft shows all of, so the card
// lists the others beside it. An input that doesn't read as its kind's has
// no draft and keeps its row: a value of another type, or missing where
// the draft can't be without it or from a list's item, an email to nobody,
// a day or a time that isn't one on the calendar (`2026-02-30`, `T25:00`),
// an event whose start and end aren't both days or both times, or are in
// zones that differ, or an input nested deeper than a draft reads. So a
// draft never shows a value other than the one the input holds, nor
// leaves out one of those it shows.

/** Where the input doesn't read as its draft: the call keeps its row. */
class UnreadableError extends Error {
  constructor() {
    super("The input doesn't read as its draft");
    this.name = "UnreadableError";
  }
}

/** Where the tool says its input holds a value (`InputPath`). */
type Path = readonly string[];

/**
 * Most levels of lists and objects a draft reads into an input: one
 * nested deeper has no draft, and its properties stay rows.
 */
const maxDepth = 64;

/**
 * The values `path` reaches in `value`, each list on the way read item by
 * item: none where the input holds nothing. A list's item that holds
 * nothing there, a value on the way that isn't an object, or one deeper
 * than `maxDepth`, is unreadable: a draft would leave it out unseen.
 */
const reached = (
  value: unknown,
  path: Path,
  inList = false,
  depth = 0
): unknown[] => {
  if (depth > maxDepth) {
    throw new UnreadableError();
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => reached(item, path, true, depth + 1));
  }
  const [name, ...rest] = path;
  if (name === undefined) {
    return [value];
  }
  if (!isRecord(value)) {
    throw new UnreadableError();
  }
  const next = Object.hasOwn(value, name) ? value[name] : undefined;
  if (next !== undefined && next !== null) {
    return reached(next, rest, inList, depth + 1);
  }
  if (inList) {
    throw new UnreadableError();
  }
  return [];
};

/** The texts `path` reaches in `input`: none where it says nothing or the input holds none. */
const textsAt = (input: object, path: Path | undefined): string[] =>
  (path === undefined ? [] : reached(input, path)).map((value) => {
    if (typeof value !== "string") {
      throw new UnreadableError();
    }
    return value;
  });

/** The one text `path` reaches in `input`, if it says where and the input holds it. */
const textAt = (input: object, path: Path | undefined): string | undefined => {
  const [text, ...more] = textsAt(input, path);
  if (more.length > 0) {
    throw new UnreadableError();
  }
  return text;
};

/** A value the draft can't be without. */
const required = (value: string | undefined): string => {
  if (value === undefined) {
    throw new UnreadableError();
  }
  return value;
};

/** The text as the draft shows it, or nothing for an absent or empty one. */
const shownText = (text: string | undefined): string | undefined =>
  text === undefined || text === "" ? undefined : shownVisibly(text);

const dayPattern = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/u;

/**
 * A time as a calendar takes it: a day and a wall-clock time (`clock`),
 * its seconds and their fraction if it has them, and its offset if it
 * carries one (RFC 3339's `Z` or `±hh:mm`).
 */
const timePattern =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<clock>(?<hour>\d{2}):(?<minute>\d{2})(?::(?<second>\d{2})(?:\.\d+)?)?(?<offset>[Zz]|[+-]\d{2}:\d{2})?)$/u;

/**
 * The day and time the digits name (year, month, day, hour, minute,
 * second), as that instant on a UTC clock, so formatting it in UTC writes
 * the input's own day and time. Unreadable for one not on the calendar:
 * setting 30 February moves it on to 2 March, and 24:00 on to the next
 * day, so a time is one only if it reads back the same.
 */
const onClock = (digits: readonly (string | undefined)[]): Date => {
  const parts = digits.map(Number);
  const [year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0] =
    parts;
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, day);
  at.setUTCHours(hour, minute, second);
  const back = [
    at.getUTCFullYear(),
    at.getUTCMonth() + 1,
    at.getUTCDate(),
    at.getUTCHours(),
    at.getUTCMinutes(),
    at.getUTCSeconds(),
  ];
  if (!parts.every((value, index) => value === back[index])) {
    throw new UnreadableError();
  }
  return at;
};

/**
 * A day (`2026-12-07`) or a time on one, as written: `at`, as `onClock`
 * makes it; for a time, `clock`, its time of day exactly as written, and
 * the offset it carries, `UTC` for `Z`.
 */
interface When {
  at: Date;
  clock: string | undefined;
  offset: string | undefined;
}

/** The day or time `text` names (`When`), unreadable if it names neither. */
const dayOrTimeOf = (text: string): When => {
  const day = dayPattern.exec(text)?.groups;
  if (day !== undefined) {
    return {
      at: onClock([day.year, day.month, day.day]),
      clock: undefined,
      offset: undefined,
    };
  }
  const time = timePattern.exec(text)?.groups;
  if (time === undefined) {
    throw new UnreadableError();
  }
  const { year, month, day: date, hour, minute, second = "0" } = time;
  return {
    at: onClock([year, month, date, hour, minute, second]),
    clock: time.clock,
    offset: time.offset?.toUpperCase() === "Z" ? "UTC" : time.offset,
  };
};

/**
 * One end of an event: the time or the day at one of its two places,
 * never both, and the zone it is in: the zone the input names for it and
 * the offset its time carries, each as written, both when it has both.
 */
const eventEnd = (
  input: object,
  time: Path,
  day: Path | undefined,
  zone: Path | undefined
): { at: Date; allDay: boolean; zone: string | undefined } => {
  const texts = [textAt(input, time), textAt(input, day)].filter(
    (text) => text !== undefined
  );
  const [text, ...more] = texts;
  if (text === undefined || more.length > 0) {
    throw new UnreadableError();
  }
  const { at, clock, offset } = dayOrTimeOf(text);
  const named = shownText(textAt(input, zone));
  const zones = [named, offset].filter((each) => each !== undefined);
  return {
    at,
    allDay: clock === undefined,
    zone: zones.length === 0 ? undefined : zones.join(", "),
  };
};

/**
 * Whether the draft shows all of `value`, whose values `paths` (from it)
 * say where it reads: each value it holds lies at one of them, each list
 * on the way read item by item. Not one nested deeper than `maxDepth`.
 */
const covers = (paths: readonly Path[], value: unknown, depth = 0): boolean => {
  if (paths.some((path) => path.length === 0)) {
    return true;
  }
  if (depth > maxDepth) {
    return false;
  }
  if (Array.isArray(value)) {
    return value.every((item) => covers(paths, item, depth + 1));
  }
  return (
    isRecord(value) &&
    Object.entries(value).every(([name, inner]) =>
      covers(
        paths.filter(([first]) => first === name).map(([, ...rest]) => rest),
        inner,
        depth + 1
      )
    )
  );
};

/** The properties of `input` the draft shows all of, reading it at `paths`. */
const shownOf = (
  input: Readonly<Record<string, unknown>>,
  paths: readonly Path[]
): string[] =>
  Object.keys(input).filter((name) => {
    const under = paths
      .filter(([first]) => first === name)
      .map(([, ...rest]) => rest);
    return under.length > 0 && covers(under, input[name]);
  });

/** A held call as its draft shows it. */
export type HeldDraft = (
  | {
      kind: "email";
      to: string[];
      cc: string[];
      bcc: string[];
      subject: string;
      body: string;
    }
  | {
      kind: "event";
      title: string;
      /**
       * Its days or wall-clock times, as those instants on a UTC clock:
       * formatted in UTC, the input's own days and times. `allDay`: days,
       * as written, the end too.
       */
      start: Date;
      end: Date;
      allDay: boolean;
      /** The zone it is in and the offset its times carry, as written. */
      timeZone: string | undefined;
      attendees: string[];
      location: string | undefined;
      notes: string | undefined;
    }
  | {
      kind: "task";
      title: string;
      /**
       * When it is due, if it is: the day (ISO 8601), and the time on it
       * as written, if it names one.
       */
      due: { day: string; time: string | undefined } | undefined;
      notes: string | undefined;
    }
) & {
  /** The input's properties the draft shows all of. */
  shown: readonly string[];
};

/** The input as a JSON object, if it is one. */
const objectOf = (input: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(input);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

/** The held call as its draft, if its tool says it makes one and its input reads as one. */
export const draftOf = (
  action: Pick<PendingAction, "description" | "input">
): HeldDraft | undefined => {
  // Read, not trusted: connect of another release may say it otherwise.
  const declared = actionShowsSchema.safeParse(action.description?.shows);
  const input = declared.success ? objectOf(action.input) : undefined;
  if (!declared.success || input === undefined) {
    return undefined;
  }
  const shows = declared.data;
  const text = (path: Path | undefined) => textAt(input, path);
  const people = (path: Path | undefined) =>
    textsAt(input, path).map(shownVisibly);
  try {
    const shown = shownOf(
      input,
      Object.values(shows).filter((path) => typeof path !== "string")
    );
    if (shows.kind === "email") {
      const to = people(shows.to);
      if (to.length === 0) {
        throw new UnreadableError();
      }
      return {
        kind: "email",
        to,
        cc: people(shows.cc),
        bcc: people(shows.bcc),
        subject: shownVisibly(required(text(shows.subject))),
        body: shownVisibly(required(text(shows.body))),
        shown,
      };
    }
    if (shows.kind === "event") {
      const start = eventEnd(
        input,
        shows.start,
        shows.startDay,
        shows.startTimeZone
      );
      const end = eventEnd(input, shows.end, shows.endDay, shows.endTimeZone);
      if (start.allDay !== end.allDay || start.zone !== end.zone) {
        throw new UnreadableError();
      }
      return {
        kind: "event",
        title: shownVisibly(required(text(shows.title))),
        start: start.at,
        end: end.at,
        allDay: start.allDay,
        timeZone: start.zone,
        attendees: people(shows.attendees),
        location: shownText(text(shows.location)),
        notes: shownText(text(shows.notes)),
        shown,
      };
    }
    const due = text(shows.due);
    const when = due === undefined ? undefined : dayOrTimeOf(due);
    return {
      kind: "task",
      title: shownVisibly(required(text(shows.title))),
      due:
        when === undefined
          ? undefined
          : { day: when.at.toISOString().slice(0, 10), time: when.clock },
      notes: shownText(text(shows.notes)),
      shown,
    };
  } catch (error) {
    if (error instanceof UnreadableError) {
      return undefined;
    }
    throw error;
  }
};

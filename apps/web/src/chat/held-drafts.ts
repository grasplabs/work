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
// the draft can't be without it or from a list's item, a day or a time
// that isn't one on the calendar (`2026-02-30`, `T25:00`), or an event
// whose times are in two zones or name their zone twice. So a draft never
// shows a value other than the one the input holds, nor leaves out one of
// those it shows.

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
 * The values `path` reaches in `value`, each list on the way read item by
 * item: none where the input holds nothing. A list's item that holds
 * nothing there, or a value on the way that isn't an object, is
 * unreadable: a draft would leave it out unseen.
 */
const reached = (value: unknown, path: Path, inList = false): unknown[] => {
  if (Array.isArray(value)) {
    return value.flatMap((item) => reached(item, path, true));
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
    return reached(next, rest, inList);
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
const required = (text: string | undefined): string => {
  if (text === undefined) {
    throw new UnreadableError();
  }
  return text;
};

/** The text as the draft shows it, or nothing for an absent or empty one. */
const shownText = (text: string | undefined): string | undefined =>
  text === undefined || text === "" ? undefined : shownVisibly(text);

const dayPattern = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/u;

/**
 * A time as a calendar takes it: a day and a wall-clock time, its seconds
 * and their fraction if it has them, and its offset if it carries one
 * (RFC 3339's `Z` or `±hh:mm`).
 */
const timePattern =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2})(?::(?<second>\d{2})(?:\.\d+)?)?(?<offset>[Zz]|[+-]\d{2}:\d{2})?$/u;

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
 * The time `text` names, as `onClock` makes it, and the offset it carries
 * if it carries one, as its zone: `UTC` for `Z`.
 */
const timeOf = (text: string): { at: Date; offset: string | undefined } => {
  const groups = timePattern.exec(text)?.groups;
  if (groups === undefined) {
    throw new UnreadableError();
  }
  const { year, month, day, hour, minute, second = "0", offset } = groups;
  return {
    at: onClock([year, month, day, hour, minute, second]),
    offset: offset?.toUpperCase() === "Z" ? "UTC" : offset,
  };
};

/**
 * An event's time and the zone it is in: the offset it carries, or else
 * the zone the input names for it. One with both names its zone twice.
 */
const zonedTime = (
  text: string,
  zone: string | undefined
): { at: Date; zone: string | undefined } => {
  const { at, offset } = timeOf(text);
  const named = shownText(zone);
  if (offset !== undefined && named !== undefined) {
    throw new UnreadableError();
  }
  return { at, zone: offset ?? named };
};

/** The day a task is due (ISO 8601): a day, or a time on it, its day as written. */
const dueDayOf = (text: string): string => {
  const day = dayPattern.exec(text)?.groups;
  const at =
    day === undefined
      ? timeOf(text).at
      : onClock([day.year, day.month, day.day]);
  return at.toISOString().slice(0, 10);
};

/**
 * Whether the draft shows all of `value`, whose values `paths` (from it)
 * say where it reads: each value it holds lies at one of them, each list
 * on the way read item by item.
 */
const covers = (paths: readonly Path[], value: unknown): boolean => {
  if (paths.some((path) => path.length === 0)) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.every((item) => covers(paths, item));
  }
  return (
    isRecord(value) &&
    Object.entries(value).every(([name, inner]) =>
      covers(
        paths.filter(([first]) => first === name).map(([, ...rest]) => rest),
        inner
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
       * Its wall-clock times in `timeZone`, as those instants on a UTC
       * clock: formatted in UTC, the input's own day and time.
       */
      start: Date;
      end: Date;
      timeZone: string | undefined;
      location: string | undefined;
      notes: string | undefined;
    }
  | {
      kind: "task";
      title: string;
      /** The day it is due (ISO 8601), if it is. */
      due: string | undefined;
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
  const shown = shownOf(
    input,
    Object.values(shows).filter((path) => typeof path !== "string")
  );
  const text = (path: Path | undefined) => textAt(input, path);
  const people = (path: Path | undefined) =>
    textsAt(input, path).map(shownVisibly);
  try {
    if (shows.kind === "email") {
      return {
        kind: "email",
        to: people(shows.to),
        cc: people(shows.cc),
        bcc: people(shows.bcc),
        subject: shownVisibly(required(text(shows.subject))),
        body: shownVisibly(required(text(shows.body))),
        shown,
      };
    }
    if (shows.kind === "event") {
      const start = zonedTime(
        required(text(shows.start)),
        text(shows.startTimeZone)
      );
      const end = zonedTime(required(text(shows.end)), text(shows.endTimeZone));
      if (start.zone !== end.zone) {
        throw new UnreadableError();
      }
      return {
        kind: "event",
        title: shownVisibly(required(text(shows.title))),
        start: start.at,
        end: end.at,
        timeZone: start.zone,
        location: shownText(text(shows.location)),
        notes: shownText(text(shows.notes)),
        shown,
      };
    }
    const due = text(shows.due);
    return {
      kind: "task",
      title: shownVisibly(required(text(shows.title))),
      due: due === undefined ? undefined : dueDayOf(due),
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

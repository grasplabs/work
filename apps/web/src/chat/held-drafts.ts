import { shownVisibly } from "@grasp-os/shared/chat";
import type { PendingAction } from "@grasp-os/shared/connect";
import { z } from "zod";

// A held call as the thing it makes, when its tool says it makes one a
// person knows by its look (`ActionDescription.shows`): an email to send,
// an event for a calendar, a task. Read from the exact input approving
// runs, value for value, never reworded, every character nobody sees as
// an escape (`shownVisibly`); `shown` names the input's properties the
// draft shows, so the card lists the others beside it. An input that
// doesn't read as its kind's has no draft and keeps its row: a day or a
// time that isn't one on the calendar too (`2026-02-30`, `T25:00`), and a
// time in a shape the calendar tools don't take, so a draft never shows a
// day other than the one the input holds, and always has one to show.

const texts = z.array(z.string());

const emailInput = z.object({
  to: texts,
  cc: texts.optional(),
  bcc: texts.optional(),
  subject: z.string(),
  body: z.string(),
});

/**
 * A wall-clock time exactly as the calendar tools take it, its zone beside
 * it: `2026-12-04T14:30`, or with seconds, never with an offset, a `Z` or
 * a fraction (calendar.create of Microsoft 365 and of Google Workspace;
 * neither makes all-day events).
 */
const wallClockPattern =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2})(?::(?<second>\d{2}))?$/u;

/**
 * The wall-clock time `text` names, as that instant on a UTC clock, so
 * formatting it in UTC writes the input's own day and time; none for any
 * other text, a time not on the calendar (`T25:00`, `02-30`) too.
 */
const wallClockOf = (text: string): Date | undefined => {
  const groups = wallClockPattern.exec(text)?.groups;
  if (groups === undefined) {
    return undefined;
  }
  const parts = [
    groups.year,
    groups.month,
    groups.day,
    groups.hour,
    groups.minute,
    groups.second ?? "0",
  ].map(Number);
  const [year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0] =
    parts;
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, day);
  at.setUTCHours(hour, minute, second);
  // Setting 30 February moves it on to 2 March, and 24:00 on to the next
  // day: a time is one only if it reads back the same.
  const back = [
    at.getUTCFullYear(),
    at.getUTCMonth() + 1,
    at.getUTCDate(),
    at.getUTCHours(),
    at.getUTCMinutes(),
    at.getUTCSeconds(),
  ];
  return back.every((value, index) => value === parts[index]) ? at : undefined;
};

const eventInput = z.object({
  subject: z.string(),
  start: z.string(),
  end: z.string(),
  timeZone: z.string().optional(),
  location: z.string().optional(),
  body: z.string().optional(),
});

const taskInput = z.object({
  title: z.string(),
  due: z.iso.date().optional(),
  note: z.string().optional(),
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
      note: string | undefined;
    }
) & {
  /** The input's properties the draft shows. */
  shown: readonly string[];
};

/** The text as the draft shows it, or nothing for an absent or empty one. */
const shownText = (text: string | undefined): string | undefined =>
  text === undefined || text === "" ? undefined : shownVisibly(text);

/** The properties of `input` among `keys`: what a draft shows of it. */
const present = (input: object, keys: readonly string[]): string[] =>
  keys.filter((key) => Object.hasOwn(input, key));

/** The input as a JSON object, if it is one. */
const objectOf = (input: string): object | undefined => {
  try {
    const value: unknown = JSON.parse(input);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? value
      : undefined;
  } catch {
    return undefined;
  }
};

/** The held call as its draft, if its tool says it makes one and its input reads as one. */
export const draftOf = (
  action: Pick<PendingAction, "description" | "input">
): HeldDraft | undefined => {
  const shows = action.description?.shows;
  const input = shows === undefined ? undefined : objectOf(action.input);
  if (input === undefined) {
    return undefined;
  }
  if (shows === "email") {
    const read = emailInput.safeParse(input);
    return read.success
      ? {
          kind: "email",
          to: read.data.to.map(shownVisibly),
          cc: (read.data.cc ?? []).map(shownVisibly),
          bcc: (read.data.bcc ?? []).map(shownVisibly),
          subject: shownVisibly(read.data.subject),
          body: shownVisibly(read.data.body),
          shown: present(input, ["to", "cc", "bcc", "subject", "body"]),
        }
      : undefined;
  }
  if (shows === "event") {
    const read = eventInput.safeParse(input);
    if (!read.success) {
      return undefined;
    }
    const { subject, timeZone, location, body } = read.data;
    const start = wallClockOf(read.data.start);
    const end = wallClockOf(read.data.end);
    if (start === undefined || end === undefined) {
      return undefined;
    }
    return {
      kind: "event",
      title: shownVisibly(subject),
      start,
      end,
      timeZone: shownText(timeZone),
      location: shownText(location),
      notes: shownText(body),
      shown: present(input, [
        "subject",
        "start",
        "end",
        "timeZone",
        "location",
        "body",
      ]),
    };
  }
  const read = taskInput.safeParse(input);
  return read.success
    ? {
        kind: "task",
        title: shownVisibly(read.data.title),
        due: read.data.due,
        note: shownText(read.data.note),
        shown: present(input, ["title", "due", "note"]),
      }
    : undefined;
};

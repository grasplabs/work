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
// time that isn't one on the calendar too (`2026-02-30`, `T25:00`), so a
// draft never shows a day other than the one the input holds.

const texts = z.array(z.string());

const emailInput = z.object({
  to: texts,
  cc: texts.optional(),
  bcc: texts.optional(),
  subject: z.string(),
  body: z.string(),
});

/** A wall-clock time, as a calendar tool takes it: its zone beside it. */
const wallClock = z.iso.datetime({ local: true });

const eventInput = z.object({
  subject: z.string(),
  start: wallClock,
  end: wallClock,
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
      /** Wall-clock times, as the input writes them, in `timeZone`. */
      start: string;
      end: string;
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
    const { subject, start, end, timeZone, location, body } = read.data;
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

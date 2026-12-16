import { shownVisibly } from "@grasp-os/shared/chat";
import { actionShowsSchema } from "@grasp-os/shared/connect";
import type { PendingAction } from "@grasp-os/shared/connect";
import {
  editablePath,
  maxEditedRecipients,
  recipientShape,
} from "@grasp-os/shared/held-edits";
import { isRecord } from "@grasp-os/shared/json";

import { toolWords } from "../connections/tool-choices.ts";

// A held call as the thing it makes, when its tool says it makes one a
// person knows by its look (`ActionDescription.shows`): an email to send,
// an event for a calendar, a task. Each value is read where the tool says
// its input holds it, whatever the vendor names it, never by a name of
// our own: from the exact input approving runs, value for value, never
// reworded, every character nobody sees as an escape (`shownVisibly`).
// What each value means (which is the subject, who is copied) is the
// tool's to say; what the draft guarantees is that it shows every text of
// a property it lists as `shown`, so the card lists the others beside it.
// An input that doesn't read as its kind's has no draft and keeps its
// rows: a value of another type, a list where one text belongs, a value
// missing where the draft can't be without it or from a list's item, an
// email to nobody, a day or a time that isn't one on the calendar
// (`2026-02-30`, `T25:00`, an offset of `+24:00`), an event whose start
// and end aren't both days or both times, or aren't in the same zone with
// the same offset, or an input nested deeper than a draft reads. So a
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
 * The values `path` reaches in `value`: none where the input holds
 * nothing. Where the draft reads `several` (recipients), each list on the
 * way is read item by item; where it reads one value, a list is
 * unreadable. A list's item that holds nothing there (an empty list too),
 * a value on the way that isn't an object, or one deeper than `maxDepth`,
 * is unreadable: a draft would leave it out unseen.
 */
const reached = (
  value: unknown,
  path: Path,
  several: boolean,
  inList = false,
  depth = 0
): unknown[] => {
  if (depth > maxDepth) {
    throw new UnreadableError();
  }
  if (Array.isArray(value)) {
    if (!several || (inList && value.length === 0)) {
      throw new UnreadableError();
    }
    return value.flatMap((item) =>
      reached(item, path, several, true, depth + 1)
    );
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
    return reached(next, rest, several, inList, depth + 1);
  }
  if (inList) {
    throw new UnreadableError();
  }
  return [];
};

/** Each of `values` as a text: unreadable if one isn't. */
const textsOf = (values: readonly unknown[]): string[] =>
  values.map((value) => {
    if (typeof value !== "string") {
      throw new UnreadableError();
    }
    return value;
  });

/**
 * The texts `path` reaches in `input`, through lists: none where it says
 * nothing or the input holds none.
 */
const textsAt = (input: object, path: Path | undefined): string[] =>
  path === undefined ? [] : textsOf(reached(input, path, true));

/** The one text `path` reaches in `input`, through no list, if it says where and the input holds it. */
const textAt = (input: object, path: Path | undefined): string | undefined =>
  path === undefined ? undefined : textsOf(reached(input, path, false))[0];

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
 * its seconds and their fraction if it has them, and, after seconds as
 * RFC 3339 has them, its offset if it carries one (`Z` or `±hh:mm`, at
 * most 23:59).
 */
const timePattern =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<clock>(?<hour>\d{2}):(?<minute>\d{2})(?::(?<second>\d{2})(?:\.\d+)?)?)(?<offset>[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/u;

/**
 * The day and time the digits name (year, month, day, hour, minute,
 * second), as that instant on a UTC clock, so formatting it in UTC writes
 * the input's own day and time. Unreadable for one not on the calendar:
 * setting 30 February moves it on to 2 March, and 24:00 on to the next
 * day, so a time is one only if it reads back the same. And for the year
 * 0, which a date formatter writes as another.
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
  if (year < 1 || !parts.every((value, index) => value === back[index])) {
    throw new UnreadableError();
  }
  return at;
};

/** The day `text` names (`2026-12-07`), as `onClock` makes it; unreadable if it names none. */
const dayOf = (text: string): Date => {
  const day = dayPattern.exec(text)?.groups;
  if (day === undefined) {
    throw new UnreadableError();
  }
  return onClock([day.year, day.month, day.day]);
};

/**
 * A time, as written: `at`, as `onClock` makes it; `clock`, its time of
 * day exactly as written; `offset`, the offset it carries, exactly as
 * written.
 */
interface Time {
  at: Date;
  clock: string;
  offset: string | undefined;
}

/** The time `text` names (`Time`), unreadable if it names none. */
const timeOf = (text: string): Time => {
  const time = timePattern.exec(text)?.groups;
  if (
    time === undefined ||
    (time.offset !== undefined && time.second === undefined)
  ) {
    throw new UnreadableError();
  }
  const { year, month, day, hour, minute, second } = time;
  return {
    at: onClock([year, month, day, hour, minute, second ?? "0"]),
    clock: time.clock ?? "",
    offset: time.offset,
  };
};

/**
 * One end of an event, as its draft shows it: its day, or its time on a
 * UTC clock (`at`), and the offset it carries as written, `UTC` for `Z`.
 */
export interface EventTime {
  at: Date;
  offset: string | undefined;
}

/**
 * One end of an event: the time or the day at `time`, or the day at
 * `day`, one of them and never both; whether it is a day; and the time
 * zone the input names for it, as written.
 */
const eventEnd = (
  input: object,
  time: Path,
  day: Path | undefined,
  zone: Path | undefined
): { when: EventTime; allDay: boolean; zone: string | undefined } => {
  const atTime = textAt(input, time);
  const atDay = textAt(input, day);
  if ((atTime === undefined) === (atDay === undefined)) {
    throw new UnreadableError();
  }
  const named = shownText(textAt(input, zone));
  if (atTime === undefined || dayPattern.test(atTime)) {
    return {
      when: {
        at: dayOf(atTime ?? atDay ?? ""),
        offset: undefined,
      },
      allDay: true,
      zone: named,
    };
  }
  const { at, offset } = timeOf(atTime);
  return {
    when: {
      at,
      offset: offset?.toUpperCase() === "Z" ? "UTC" : offset,
    },
    allDay: false,
    zone: named,
  };
};

/**
 * The day a task is due (ISO 8601), and the time on it it names, exactly
 * as written, its offset too.
 */
const dueOf = (text: string): { day: string; time: string | undefined } => {
  if (dayPattern.test(text)) {
    return { day: dayOf(text).toISOString().slice(0, 10), time: undefined };
  }
  const { at, clock, offset } = timeOf(text);
  return {
    day: at.toISOString().slice(0, 10),
    time: `${clock}${offset ?? ""}`,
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

/** The texts a draft shows that its person may change, by the draft's own names. */
type DraftText = "body" | "location" | "notes" | "subject" | "title";

/** A held call as its draft shows it. */
export type HeldDraft = (
  | {
      kind: "email";
      to: string[];
      toField?: { path: Path; limit: number };
      cc: string[];
      bcc: string[];
      subject: string;
      body: string;
    }
  | {
      kind: "event";
      title: string;
      /**
       * Its days or wall-clock times (`EventTime`): formatted in UTC, the
       * input's own days and times. `allDay`: days, the end too.
       */
      start: EventTime;
      end: EventTime;
      allDay: boolean;
      /**
       * The time zone the input names for its times, as written. An offset
       * is not one: it stays beside its time (`EventTime.offset`), `Z` as
       * `UTC`.
       */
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
       * exactly as written, its offset too, if it names one.
       */
      due: { day: string; time: string | undefined } | undefined;
      notes: string | undefined;
    }
) & {
  /** The input's properties the draft shows all of. */
  shown: readonly string[];
  /**
   * Where the input holds each text its person may change on the card
   * (`HeldEdits`): one the draft shows exactly as it is. A text with a
   * character nobody sees is shown with it escaped, so changing what is
   * shown would change what it says.
   */
  places: Partial<Record<DraftText, Path>>;
};

/** The places of `texts`, each by its name, that hold what the draft shows of them. */
const placesOf = (
  input: object,
  texts: Partial<Record<DraftText, Path | undefined>>
): HeldDraft["places"] =>
  Object.fromEntries(
    Object.entries(texts).filter(([, path]) => {
      if (path === undefined || !editablePath(path)) {
        return false;
      }
      const text = textAt(input, path);
      return text !== undefined && shownVisibly(text) === text;
    })
  );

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
        places: placesOf(input, { subject: shows.subject, body: shows.body }),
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
      // Each compared on its own: the zone named, and the offset carried.
      if (
        start.allDay !== end.allDay ||
        start.zone !== end.zone ||
        start.when.offset !== end.when.offset
      ) {
        throw new UnreadableError();
      }
      return {
        kind: "event",
        title: shownVisibly(required(text(shows.title))),
        start: start.when,
        end: end.when,
        allDay: start.allDay,
        timeZone: start.zone,
        attendees: people(shows.attendees),
        location: shownText(text(shows.location)),
        notes: shownText(text(shows.notes)),
        shown,
        places: placesOf(input, {
          title: shows.title,
          location: shows.location,
          notes: shows.notes,
        }),
      };
    }
    const due = text(shows.due);
    return {
      kind: "task",
      title: shownVisibly(required(text(shows.title))),
      due: due === undefined ? undefined : dueOf(due),
      notes: shownText(text(shows.notes)),
      shown,
      places: placesOf(input, { title: shows.title, notes: shows.notes }),
    };
  } catch (error) {
    if (error instanceof UnreadableError) {
      return undefined;
    }
    throw error;
  }
};

/** Chat also receives writes without a connector-supplied draft description. */
export type ChatDraft =
  | HeldDraft
  | ({
      places: HeldDraft["places"];
      shown: readonly string[];
    } & (
      | { kind: "issue"; title: string; notes: string | undefined }
      | { kind: "message"; target: string; body: string }
    ));

const messageDraft = (
  input: Record<string, unknown>
): ChatDraft | undefined => {
  const field = (...keys: string[]) =>
    keys.find((key) => typeof input[key] === "string");
  const target = field(
    "channel",
    "channel_name",
    "recipient",
    "user",
    "to",
    "channelId",
    "channel_id",
    "chatId",
    "chat_id"
  );
  const key = field("body", "text", "message");
  const body = key === undefined ? ["body", "content"] : [key];
  const text =
    key === undefined && isRecord(input.body)
      ? input.body.content
      : input[key ?? "body"];
  if (target === undefined || typeof text !== "string") {
    return undefined;
  }
  return {
    kind: "message",
    target: shownVisibly(String(input[target])),
    body: shownVisibly(text),
    shown: shownOf(input, [[target], body]),
    places: placesOf(input, { body }),
  };
};

// A connector can describe arbitrary display paths. Offer replacement only
// for the exact To field the card reads, in its existing wire format.
const toFieldOf = (
  input: Record<string, unknown>,
  path: Path
): Extract<HeldDraft, { kind: "email" }>["toField"] => {
  const [first, second, third, fourth] = path;
  if (path.length === 1 && first === "to") {
    const shape = recipientShape(input.to, path);
    if (shape === "single" || shape === "list") {
      return { path, limit: shape === "single" ? 1 : maxEditedRecipients };
    }
  }
  if (
    first === "message" &&
    second === "toRecipients" &&
    third === "emailAddress" &&
    fourth === "address" &&
    path.length === 4 &&
    isRecord(input.message)
  ) {
    const list = path.slice(0, 2);
    if (recipientShape(input.message.toRecipients, list) === "graph") {
      return { path: list, limit: maxEditedRecipients };
    }
  }
  return undefined;
};

const declaredDraft = (
  action: PendingAction,
  input: Record<string, unknown>
): HeldDraft | undefined => {
  const shows = action.description?.shows;
  const draft = draftOf(action);
  if (
    draft?.kind !== "email" ||
    shows?.kind !== "email" ||
    draft.to.length > maxEditedRecipients
  ) {
    return draft;
  }
  const toField = toFieldOf(input, shows.to);
  return toField === undefined ? draft : { ...draft, toField };
};

// The structured summary walks extra fields, too. Keep the generic card
// with its exact input if even an undescribed field exceeds the draft depth.
const withinDraftDepth = (value: unknown, depth = 0): boolean => {
  if (depth > maxDepth) {
    return false;
  }
  return (
    typeof value !== "object" ||
    value === null ||
    Object.values(value).every((child: unknown) =>
      withinDraftDepth(child, depth + 1)
    )
  );
};

/** Recognize only creation and sending operations. Every other property
 * stays in the summary, including any extra nested fields alongside body.content. */
export const chatDraftOf = (
  action: PendingAction,
  provider: string
): ChatDraft | undefined => {
  if (action.visits !== undefined) {
    return undefined;
  }
  const input = objectOf(action.input);
  if (input === undefined || !withinDraftDepth(input)) {
    return undefined;
  }
  if (action.description?.shows !== undefined) {
    return declaredDraft(action, input);
  }
  const app = provider.toLowerCase();
  const operation = toolWords(action.action, app);
  const field = (...keys: string[]) =>
    keys.find((key) => typeof input[key] === "string");
  if (
    ["linear", "jira", "github", "notion"].includes(app) &&
    (operation === "Create issue" ||
      operation === "Create task" ||
      (operation === "Save issue" && !Object.hasOwn(input, "id")))
  ) {
    const title = field("title", "summary");
    if (title === undefined) {
      return undefined;
    }
    const notes = field("description", "body", "notes");
    return {
      kind: operation === "Create task" ? "task" : "issue",
      due: undefined,
      title: shownVisibly(String(input[title])),
      notes:
        notes === undefined ? undefined : shownVisibly(String(input[notes])),
      shown: notes === undefined ? [title] : [title, notes],
      places: placesOf(input, {
        title: [title],
        notes: notes === undefined ? undefined : [notes],
      }),
    };
  }
  if (
    ![
      "slack",
      "teams",
      "microsoftteams",
      "microsoft-teams",
      "microsoft teams",
    ].includes(app) ||
    !/^(?:Send|Post|Chat post) (?:(?:channel|chat|direct) )?message$/u.test(
      operation
    )
  ) {
    return undefined;
  }
  return messageDraft(input);
};

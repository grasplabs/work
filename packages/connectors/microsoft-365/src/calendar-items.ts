import {
  brainContentVersion,
  brainItem,
  eventAbout,
  sync,
  ToolError,
  v,
} from "@grasp-os/sdk/connector";
import type {
  Api,
  BrainContent,
  Infer,
  SyncPage,
} from "@grasp-os/sdk/connector";

import { calendarTools } from "./calendar.ts";
import { codeOf, itemId, requestsPerRead, restart } from "./drive-delta.ts";
import { deltaTokenOf, tokenGoneCodes } from "./graph.ts";

// A person's own Outlook calendar as the Brain's items (GRA-2311), on the
// declared sync: every event of their primary calendar within a window,
// then what changed and what went away, each event's text read by its ID
// when the Brain asks for it. It replaced the native sync of the same
// name, whose items core kept under the same IDs: connect's tests hold it
// to the items and text that sync gave
// (outlook-calendar-declared-sync.test.ts).
//
// Whose calendar: the signed-in person's, as everything under `/me` is,
// so the sync takes no place. Its one reader is their Entra object ID
// (`GET /me`), in lower case, as the sign-in's subject (`oid`) names them:
// attendees aren't readers, as core keeps the events in the owner's own
// store.
//
// How it reads: calendarView delta, the change feed Graph v1.0 has for
// events, which reads a window of the person's primary calendar
// (https://learn.microsoft.com/en-us/graph/api/event-delta?view=graph-rest-1.0).
// A calendar view holds each occurrence of a recurring event as an event
// of its own. The window is one year back and one year ahead of when the
// listing began, kept in the checkpoint. Connect's daily relist lists the
// window around its own start, but its end never moves the changes'
// checkpoint (connect's sync-index.ts, `[relist]`): the changes go on in
// the window of the listing they came from, so a checkpoint of changes
// whose listing began more than a year ago, its window's end now past,
// lists again. Graph's next and delta links are never
// followed: only their `$skiptoken` or `$deltatoken` is kept, which carry
// the window ("Microsoft Graph automatically encodes any specified
// parameters into the token portion"), and the request is built here.
//
// What goes away: an entry under `@removed` (deleted, or changed outside
// the window) and a cancelled event (`isCancelled`), which are the
// changes' deleted IDs. A listing names none: what it doesn't list, the
// listing's end removes.
//
// Pages: an event comes whole in the feed, body and all, and calendarView
// delta takes no `$select`, so Graph is asked for one event per page
// (`Prefer: odata.maxpagesize=1`): an answer of several large events could
// pass what connect's egress reads of one answer. One page of the sync
// follows Graph's pages, a request each, until the delta link, the
// isolate's requests, the page's clock or a page's records or deleted IDs.

const me = "/me";
const delta = `${me}/calendarView/delta`;
const events = `${me}/events`;
const event = `${events}/{item}`;

/** A year, in ms: the window's reach either side of the listing's start. */
const year = 365 * 24 * 60 * 60 * 1000;

/**
 * How long a page goes on asking Graph, in ms: within the 10 s connect
 * waits for a poll's answer, with room to answer.
 */
const pageMillis = 8000;

/** A page's records, and its deleted IDs: at most this many each. */
const pageRecords = 100;

/**
 * One event per page, immutable IDs, bodies as text, times in UTC
 * (event-delta, Prefer).
 */
const prefer =
  'odata.maxpagesize=1, IdType="ImmutableId", outlook.body-content-type="text", outlook.timezone="UTC"';

/** One event read on its own, as the feed gives it. */
const eventPrefer =
  'IdType="ImmutableId", outlook.body-content-type="text", outlook.timezone="UTC"';

/** A series master looked up by its immutable ID. */
const masterPrefer = 'IdType="ImmutableId"';

/** What an event's text reads of it, when it is read on its own. */
const eventFields = [
  "id",
  "subject",
  "body",
  "start",
  "end",
  "isAllDay",
  "type",
  "isOrganizer",
  "responseRequested",
  "responseStatus",
  "isCancelled",
  "originalStartTimeZone",
  "originalEndTimeZone",
  "seriesMasterId",
  "location",
  "onlineMeeting",
  "webLink",
  "organizer",
  "attendees",
].join(",");

const DateTime = v
  .object({
    dateTime: v.string().nullable().optional(),
    timeZone: v.string().nullable().optional(),
  })
  .nullable()
  .optional();

/**
 * How an event repeats: its pattern and range
 * (https://learn.microsoft.com/en-us/graph/api/resources/patternedrecurrence?view=graph-rest-1.0).
 */
const RecurrenceSchema = v
  .object({
    pattern: v
      .object({
        type: v.string().nullable().optional(),
        interval: v.number().integer().nullable().optional(),
        daysOfWeek: v.array(v.string()).nullable().optional(),
        dayOfMonth: v.number().integer().nullable().optional(),
        month: v.number().integer().nullable().optional(),
        index: v.string().nullable().optional(),
      })
      .nullable()
      .optional(),
    range: v
      .object({
        type: v.string().nullable().optional(),
        startDate: v.string().nullable().optional(),
        endDate: v.string().nullable().optional(),
        numberOfOccurrences: v.number().integer().nullable().optional(),
        recurrenceTimeZone: v.string().nullable().optional(),
      })
      .nullable()
      .optional(),
  })
  .nullable()
  .optional();
type Recurrence = Infer<typeof RecurrenceSchema>;

const Masters = v.object({
  value: v.array(v.object({ id: v.string(), recurrence: RecurrenceSchema })),
});

const Address = v.object({
  emailAddress: v
    .object({
      name: v.string().nullable().optional(),
      address: v.string().nullable().optional(),
    })
    .nullable()
    .optional(),
});

const Attendee = Address.extend({
  status: v
    .object({ response: v.string().nullable().optional() })
    .nullable()
    .optional(),
});

/**
 * An event, as its content read reads it
 * (https://learn.microsoft.com/en-us/graph/api/resources/event?view=graph-rest-1.0).
 */
const EventSchema = v.object({
  id: v.string(),
  subject: v.string().nullable().optional(),
  body: v
    .object({ content: v.string().nullable().optional() })
    .nullable()
    .optional(),
  start: DateTime,
  end: DateTime,
  isAllDay: v.boolean().nullable().optional(),
  type: v.string().nullable().optional(),
  isOrganizer: v.boolean().nullable().optional(),
  responseRequested: v.boolean().nullable().optional(),
  responseStatus: v
    .object({ response: v.string().nullable().optional() })
    .nullable()
    .optional(),
  isCancelled: v.boolean().nullable().optional(),
  originalStartTimeZone: v.string().nullable().optional(),
  originalEndTimeZone: v.string().nullable().optional(),
  seriesMasterId: v.string().nullable().optional(),
  location: v
    .object({ displayName: v.string().nullable().optional() })
    .nullable()
    .optional(),
  onlineMeeting: v
    .object({ joinUrl: v.string().nullable().optional() })
    .nullable()
    .optional(),
  webLink: v.string().nullable().optional(),
  organizer: Address.nullable().optional(),
  attendees: v.array(Attendee.nullable()).nullable().optional(),
});
type CalendarEvent = Infer<typeof EventSchema>;

/**
 * An entry of the feed, as a page reads it: an event as it now is, or one
 * removed. Only what makes its item and says it is gone: the rest of an
 * event comes whole in the feed and is dropped unread, so an event with
 * thousands of attendees never takes a page past what a check reads
 * (`too_large`), which would stop the sync on it for good. Its text is
 * the content read's (`EventSchema`).
 */
const EntrySchema = v.object({
  id: v.string(),
  // An entry removed from the view: `deleted`, or `changed` out of it.
  "@removed": v.object({ reason: v.string().nullable().optional() }).optional(),
  changeKey: v.string().nullable().optional(),
  lastModifiedDateTime: v.string().nullable().optional(),
  subject: v.string().nullable().optional(),
  isCancelled: v.boolean().nullable().optional(),
});
type FeedEntry = Infer<typeof EntrySchema>;

const Feed = v.object({
  value: v.array(EntrySchema),
  "@odata.nextLink": v.string().optional(),
  "@odata.deltaLink": v.string().optional(),
});
type FeedPage = Infer<typeof Feed>;

const Me = v.object({ id: v.string().min(1) });

/** A token of Graph's: a page's next (`skip`) or the round's end (`delta`). */
const Token = v.object({
  kind: v.enum(["skip", "delta"]),
  value: v.string().min(1),
});
type GraphToken = Infer<typeof Token>;

/**
 * Where a read goes on from, and when its listing began (ms since the
 * epoch, the window's middle): the listing's next page, or the token its
 * changes go on from. Each is one mode's whole checkpoint; an empty or
 * mixed one is neither.
 */
const PositionSchema = v.union(
  v.object({
    listing: v.object({ began: v.number().integer(), skip: v.string().min(1) }),
  }),
  v.object({
    changes: v.object({ began: v.number().integer(), token: Token }),
  })
);
type Position = Infer<typeof PositionSchema>;

/** The position `checkpoint` names; one it can't read starts over. */
const positionOf = (checkpoint: string): Position => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(checkpoint);
  } catch {
    parsed = undefined;
  }
  const checked = PositionSchema["~standard"].validate(parsed);
  if (checked instanceof Promise || checked.issues !== undefined) {
    throw restart("Not a checkpoint of this sync");
  }
  return checked.value;
};

/**
 * Whether Graph no longer takes the token the sync kept and sent: a 410,
 * the SDK's `gone`, whatever code it names (Graph's sync reset); one of
 * its codes for that (graph.ts `tokenGoneCodes`); or not found, as the native sync
 * took a 404 to a token. A needless new listing costs a listing; a token
 * that is gone and not taken as gone would stop the calendar's sync for
 * good. Without a token, as a listing's first page reads, there is none
 * to have lost: the page fails, and is read again from there, never a
 * listing started over and over.
 */
const isTokenGone = (error: unknown, fromToken: boolean): boolean =>
  fromToken &&
  error instanceof ToolError &&
  (codeOf(error) === "gone" ||
    codeOf(error) === "not_found" ||
    (error.reason !== undefined &&
      tokenGoneCodes.has(error.reason.toLowerCase())));

/** An ISO 8601 time in UTC, to the second, as calendarView takes it. */
const isoOf = (time: number): string =>
  new Date(time).toISOString().replace(/\.\d+Z$/u, "Z");

/** One page of the feed: from a token, or the listing's start. */
const feedPage = async (
  api: Api,
  began: number,
  token: GraphToken | null
): Promise<FeedPage> => {
  try {
    return await api.get(delta, {
      query:
        token === null
          ? {
              startDateTime: isoOf(began - year),
              endDateTime: isoOf(began + year),
            }
          : { [`$${token.kind}token`]: token.value },
      headers: { prefer },
      returns: Feed,
    });
  } catch (error) {
    if (isTokenGone(error, token !== null)) {
      throw restart("Graph no longer has the changes from there");
    }
    throw error;
  }
};

// The event's text, as the native sync it replaced wrote it (`addressOf`,
// `whenOf`, `words`, `patternOf`, `rangeOf`, `repeatsOf`, `textOf`).

/** A person, as an event's line writes them. */
const addressOf = (
  person: Infer<typeof Address> | null | undefined
): string => {
  const name = person?.emailAddress?.name ?? "";
  const address = person?.emailAddress?.address ?? "";
  if (name === "" || name === address) {
    return address;
  }
  return address === "" ? name : `${name} <${address}>`;
};

/** A start or end, as an event's line writes it. */
const whenOf = (time: Infer<typeof DateTime>): string =>
  [time?.dateTime ?? "", time?.timeZone ?? ""].filter(Boolean).join(" ");

/** A field's words, or nothing when it is unset or empty. */
const words = (
  value: string | number | null | undefined,
  write: (value: string) => string
): string =>
  value === null || value === undefined || value === "" || value === 0
    ? ""
    : write(String(value));

/** The unit each pattern type counts its interval in (patternedRecurrence). */
const units: Readonly<Record<string, string>> = {
  daily: "day",
  weekly: "week",
  absoluteMonthly: "month",
  relativeMonthly: "month",
  absoluteYearly: "year",
  relativeYearly: "year",
};

/** How often a recurrence repeats: its pattern. */
const patternOf = (
  pattern: NonNullable<NonNullable<Recurrence>["pattern"]>
): string =>
  [
    `${pattern.type ?? ""},`,
    `every ${pattern.interval ?? 1} ${units[pattern.type ?? ""] ?? ""}`.trim(),
    words(pattern.index, (index) => `the ${index}`),
    words((pattern.daysOfWeek ?? []).join(", "), (days) => `on ${days}`),
    words(pattern.dayOfMonth, (day) => `on day ${day}`),
    words(pattern.month, (month) => `of month ${month}`),
  ]
    .filter(Boolean)
    .join(" ");

/** How long a recurrence repeats: its range. */
const rangeOf = (range: NonNullable<Recurrence>["range"]): string => {
  const ends: Readonly<Record<string, string>> = {
    endDate: words(range?.endDate, (date) => `until ${date}`),
    numbered: words(range?.numberOfOccurrences, (count) => `${count} times`),
    noEnd: "no end",
  };
  const span = [
    words(range?.startDate, (date) => `from ${date}`),
    ends[range?.type ?? ""] ?? "",
  ]
    .filter(Boolean)
    .join(", ");
  return [span, words(range?.recurrenceTimeZone, (zone) => `(${zone})`)]
    .filter(Boolean)
    .join(" ");
};

/** How a recurrence repeats, as an event's line writes it. */
const repeatsOf = (recurrence: Recurrence): string => {
  const pattern = recurrence?.pattern;
  if (pattern === null || pattern === undefined) {
    return "";
  }
  return [patternOf(pattern), rangeOf(recurrence?.range)]
    .filter(Boolean)
    .join("; ");
};

/**
 * An attendee as an event names them, always ending with `(<status>)` written
 * by this connector (`none` when Graph reports none) so a display name ending
 * in parentheses (such as `Eve (accepted)`) can never fake an answer.
 */
const attendeeOf = (person: Infer<typeof Attendee> | null): string => {
  const label = addressOf(person);
  if (label === "") {
    return "";
  }
  const status =
    (person?.status?.response ?? "").replaceAll(/[\r\n]+/gu, " ").trim() ||
    "none";
  return `${label} (${status})`;
};

/** The calendar owner's own answer to the event, when Graph reports one. */
const myResponseOf = (each: CalendarEvent): string => {
  if (each.isOrganizer === true) {
    return "organizer";
  }
  const response = each.responseStatus?.response ?? "";
  return response === "none" ? "" : response;
};

/** Folds line breaks to spaces so no header value can forge another header line. */
const oneLine = (value: string): string => value.replaceAll(/[\r\n]+/gu, " ");

/** An event's text: its lines, then its body as text. */
const textOf = (each: CalendarEvent, repeats: string): string => {
  const lines: [string, string][] = [
    ["Format", "calendar-v2"],
    ["Subject", each.subject ?? ""],
    ["Start", whenOf(each.start)],
    ["End", whenOf(each.end)],
    ["Time zone", each.originalStartTimeZone ?? ""],
    [
      "End time zone",
      each.originalEndTimeZone === each.originalStartTimeZone
        ? ""
        : (each.originalEndTimeZone ?? ""),
    ],
    ["Repeats", repeats],
    ["All day", each.isAllDay === true ? "yes" : ""],
    ["Location", each.location?.displayName ?? ""],
    ["Video call", each.onlineMeeting?.joinUrl ?? ""],
    ["Link", each.webLink ?? ""],
    ["Your response", myResponseOf(each)],
    ["Organizer", addressOf(each.organizer)],
    ...(each.attendees ?? []).map((person): [string, string] => [
      "Attendee",
      attendeeOf(person),
    ]),
  ];
  const header = lines
    .filter(([, value]) => value !== "")
    .map(([name, value]) => `${name}: ${oneLine(value)}`);
  return `${header.join("\n")}\n\n${each.body?.content ?? ""}`;
};

/** Whether an entry says the event is gone: removed, or cancelled. */
const isGone = (each: FeedEntry | CalendarEvent): boolean =>
  ("@removed" in each && each["@removed"] !== undefined) ||
  each.isCancelled === true;

/** The person's own Entra object ID, in lower case: their events' reader. */
const ownerOf = async (api: Api): Promise<string> => {
  const { id } = await api.get(me, {
    query: { $select: "id" },
    returns: Me,
  });
  return id.toLowerCase();
};

/**
 * One event as the Brain's item, its owner its one reader. An event
 * without a change key or time doesn't fit an item, which the SDK then
 * leaves out by its ID.
 */
const itemOf = (owner: string, each: FeedEntry) => {
  const rawVersion = each.changeKey ?? "";
  return {
    id: each.id,
    kind: "event" as const,
    version: brainContentVersion(rawVersion),
    changedAt: each.lastModifiedDateTime ?? "",
    title: oneLine(each.subject ?? ""),
    readers: [{ kind: "account" as const, id: owner }],
    changedBy: null,
    partOf: null,
  };
};

/**
 * The page `entries` make, the last entry of each event counting (an
 * event that changed twice in a round may come twice): what stands as
 * records, and, in changes, what went as deleted IDs.
 */
const pageOf = (
  owner: string,
  entries: readonly FeedEntry[],
  changes: boolean
) => {
  const standing = [
    ...new Map(entries.map((each) => [each.id, each])).values(),
  ];
  return {
    records: standing
      .filter((each) => !isGone(each))
      .map((each) => itemOf(owner, each)),
    deleted: changes
      ? standing.filter((each) => isGone(each)).map(({ id }) => id)
      : [],
  };
};

/** Where a read is: when its listing began, and Graph's token from there. */
interface Reading {
  began: number;
  token: GraphToken | null;
}

/** The checkpoint `reading` is, in `changes` or the listing. */
const checkpointOf = ({ began, token }: Reading, changes: boolean): string => {
  if (changes) {
    return JSON.stringify({ changes: { began, token } });
  }
  if (token?.kind !== "skip") {
    throw new Error("A listing goes on from a skip token");
  }
  return JSON.stringify({ listing: { began, skip: token.value } });
};

/** What one page reads with: whose events, in which mode, until when. */
interface PageRead {
  api: Api;
  owner: string;
  changes: boolean;
  /** When it stops asking Graph (ms since the epoch). */
  until: number;
}

/**
 * The rest of a page from `at`, having taken `entries`, `sent` the
 * page's requests once Graph's page from `at` is read: Graph's pages,
 * one after another, while a request, time and
 * room for records are left, to the round's delta link, from which the
 * changes go on. Graph's page that would take the page past its records
 * or deleted IDs is read again by the next page; one that alone passes
 * them fails it.
 */
const followFeed = async (
  read: PageRead,
  at: Reading,
  entries: readonly FeedEntry[],
  sent: number
): Promise<SyncPage<typeof brainItem>> => {
  const { owner, changes } = read;
  const feed = await feedPage(read.api, at.began, at.token);
  const taken = pageOf(owner, [...entries, ...feed.value], changes);
  if (
    taken.records.length > pageRecords ||
    taken.deleted.length > pageRecords
  ) {
    if (entries.length === 0) {
      throw new ToolError("Graph's page holds more events than a page takes", {
        code: "failed",
      });
    }
    return {
      ...pageOf(owner, entries, changes),
      checkpoint: checkpointOf(at, changes),
      hasMore: true,
    };
  }
  const next = feed["@odata.nextLink"];
  const end = feed["@odata.deltaLink"];
  if (next === undefined && end === undefined) {
    throw new ToolError("Graph's page has no link on", { code: "failed" });
  }
  if (next === undefined) {
    return {
      ...taken,
      checkpoint: checkpointOf(
        { began: at.began, token: deltaTokenOf(end ?? "", "delta") },
        true
      ),
      hasMore: false,
    };
  }
  const on = { began: at.began, token: deltaTokenOf(next, "skip") };
  if (sent >= requestsPerRead || Date.now() >= read.until) {
    return { ...taken, checkpoint: checkpointOf(on, changes), hasMore: true };
  }
  return await followFeed(read, on, [...entries, ...feed.value], sent + 1);
};

/** One page from `from`, in the listing or in `changes`. */
const readPage = async (
  api: Api,
  from: Reading,
  changes: boolean
): Promise<SyncPage<typeof brainItem>> => {
  if (Date.now() - from.began > year) {
    throw new ToolError("The calendar's window moved", { code: "restart" });
  }
  const until = Date.now() + pageMillis;
  const owner = await ownerOf(api);
  // The owner's read was the page's first request: the feed's first is
  // its second.
  return await followFeed({ api, owner, changes, until }, from, [], 2);
};

/**
 * An OData string literal of `text`: in single quotes, each one in it
 * doubled (OData's ABNF, `SQUOTE-in-string`).
 */
const odataString = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/**
 * Why Graph may refuse a series' lookup for good, which no retry mends:
 * the filter refused (`invalid`), nothing there (`not_found`), or an
 * answer past what a check reads (`too_large`).
 */
const lookupRefusals: ReadonlySet<string> = new Set([
  "invalid",
  "not_found",
  "too_large",
]);

/**
 * How the series `master` repeats, from its `recurrence`, looked up
 * through the events list by its ID. Filtering events by `id` isn't
 * documented (event-list documents `$filter`, not on which fields), so a
 * lookup Graph refuses for good or that finds nothing leaves the line
 * out, never the event's text: to confirm on a real tenant. Any other
 * failure (a rate limit, a lost sign-in, Graph down) fails the read, as
 * the text it would give lacks the line until the event changes again. A
 * path of the master's own (`/me/events/{master}`) isn't one a content
 * read may send: connect holds its `{item}` to the IDs asked for.
 */
const repeatsOfSeries = async (api: Api, master: string): Promise<string> => {
  try {
    const { value } = await api.get(events, {
      query: {
        $filter: `id eq ${odataString(master)}`,
        $select: "id,recurrence",
      },
      headers: { prefer: masterPrefer },
      returns: Masters,
    });
    const found = value.find(({ id }) => id === master);
    return found === undefined ? "" : repeatsOf(found.recurrence);
  } catch (error) {
    if (lookupRefusals.has(codeOf(error) ?? "")) {
      return "";
    }
    throw error;
  }
};

/**
 * The content one read answers together, as JSON (`syncPageLimits
 * .contentBytes`): an event that would take it past this is left for the
 * Brain to ask for again.
 */
const maxReadBytes = 8 * 1024 * 1024;

/**
 * A content read's state: requests left, bytes of content left to answer
 * (`maxReadBytes`), and each series' line read so far.
 */
interface ContentRead {
  api: Api;
  left: number;
  room: number;
  repeats: Map<string, string>;
}

/**
 * Whether `id` can be read on its own path: connect's egress sends it as
 * one segment (`itemId`), no `/`, `\`, `?`, `#`, `%`, `;` or `:`, not `.`,
 * `..` or a batch endpoint's name.
 */
const isPathSegment = (id: string): boolean => {
  const checked = itemId["~standard"].validate(id);
  return !(checked instanceof Promise) && checked.issues === undefined;
};

const factsOf = (found: CalendarEvent) => {
  // Graph supplies a local dateTime in the zone requested by eventPrefer.
  const start = Date.parse(`${found.start?.dateTime ?? ""}Z`);
  const pending =
    found.type === "singleInstance" &&
    found.isAllDay === false &&
    found.isOrganizer === false &&
    found.responseRequested !== false &&
    found.responseStatus?.response === "notResponded";
  return eventAbout({
    at: start,
    end: Date.parse(`${found.end?.dateTime ?? ""}Z`),
    allDay: found.isAllDay === true,
    title: oneLine(found.subject ?? ""),
    bodyLength: found.body?.content?.length ?? 0,
    html: false,
    pending,
    organizer: found.organizer?.emailAddress ?? null,
    attendees: (found.attendees ?? []).flatMap((attendee) =>
      attendee?.emailAddress
        ? [
            {
              ...attendee.emailAddress,
              response: attendee.status?.response,
            },
          ]
        : []
    ),
    myResponse: myResponseOf(found),
    location: found.location?.displayName,
    joinUrl: found.onlineMeeting?.joinUrl,
    eventUrl: found.webLink,
  });
};

/**
 * An event's content: its text, or none once it is cancelled or gone
 * (404), or past what connect's egress reads of one answer, which no
 * retry mends. An event whose ID no path can carry (Graph documents no
 * character set for its IDs) has none either, unasked: refused, it would
 * fail the whole read, every time it is asked for.
 */
const contentOf = async (
  read: ContentRead,
  id: string
): Promise<BrainContent> => {
  if (!isPathSegment(id)) {
    return { id, content: null };
  }
  let found: CalendarEvent;
  try {
    read.left -= 1;
    found = await read.api.get(event, {
      path: { item: id },
      query: { $select: eventFields },
      headers: { prefer: eventPrefer },
      returns: EventSchema,
    });
  } catch (error) {
    if (codeOf(error) === "not_found" || codeOf(error) === "too_large") {
      return { id, content: null };
    }
    throw error;
  }
  if (isGone(found)) {
    return { id, content: null };
  }
  const master = found.seriesMasterId ?? "";
  let repeats = master === "" ? "" : read.repeats.get(master);
  if (repeats === undefined) {
    read.left -= 1;
    repeats = await repeatsOfSeries(read.api, master);
    read.repeats.set(master, repeats);
  }
  const about = factsOf(found);
  return {
    id,
    content: { type: "text", text: textOf(found, repeats) },
    ...(about === undefined ? {} : { about }),
  };
};

/** What `content` takes of a read's answer: its bytes as JSON. */
const bytesOf = (content: BrainContent["content"]): number =>
  new TextEncoder().encode(JSON.stringify(content)).byteLength;

/**
 * The content of `ids`, one event at a time, in order, while two requests
 * (the event's, and its series' once a read), time and the read's room
 * are left. One that doesn't fit what is left ends the read, unless it is
 * the first, which alone takes more than a read answers and so has none.
 * The IDs left out are the Brain's to ask for again.
 */
const contentsOf = async (
  read: ContentRead,
  ids: readonly string[],
  deadline: number
): Promise<BrainContent[]> => {
  const [id, ...rest] = ids;
  if (id === undefined || read.left < 2 || Date.now() >= deadline) {
    return [];
  }
  // Nothing answered yet: every answer, none's too, takes bytes.
  const first = read.room === maxReadBytes;
  const each = await contentOf(read, id);
  const size = bytesOf(each.content);
  if (size > read.room) {
    return first ? [{ id, content: null }] : [];
  }
  read.room -= size;
  return [each, ...(await contentsOf(read, rest, deadline))];
};

/**
 * The person's own calendar: its events in the window, changes and
 * removals, read through `me.calendarView.list`.
 */
export const calendarItems = sync({
  description: "The events of a person's own calendar, for the Brain",
  action: calendarTools["me.calendarView.list"],
  routes: [`GET ${me}`, `GET ${delta}`],
  record: brainItem,
  handler: async ({ api, checkpoint, mode }) => {
    const position = checkpoint === null ? null : positionOf(checkpoint);
    if (mode === "listing") {
      // A checkpoint of changes, read as a listing's: the caller asked wrong.
      if (position !== null && !("listing" in position)) {
        throw new Error("Not a listing's checkpoint");
      }
      return await readPage(
        api,
        position === null
          ? { began: Date.now(), token: null }
          : {
              began: position.listing.began,
              token: { kind: "skip", value: position.listing.skip },
            },
        false
      );
    }
    if (position === null || !("changes" in position)) {
      throw new Error("Not a checkpoint of changes");
    }
    return await readPage(api, position.changes, true);
  },
  content: {
    routes: [`GET ${event}`, `GET ${events}`],
    read: async ({ ids, deadline }, api) =>
      await contentsOf(
        { api, left: requestsPerRead, room: maxReadBytes, repeats: new Map() },
        ids,
        deadline
      ),
  },
});

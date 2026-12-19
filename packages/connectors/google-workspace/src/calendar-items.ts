import {
  brainContentVersion,
  brainItem,
  contentBytes,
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

import { calendarTools, primaryEvents } from "./calendar.ts";
import { apisHost } from "./google.ts";

// A person's own calendar as the Brain's items (GRA-2311), on the declared
// sync: every event in it, then what changed and what was cancelled, each
// event's text read by its ID when the Brain asks for it. It replaced the
// native sync of the same name, whose items core kept under the same IDs:
// connect's tests hold it to the items and text that sync gave
// (google-calendar-declared-sync.test.ts).
//
// Which calendar: the signed-in person's primary one, which Google names
// by its `primary` keyword ("the primary calendar of the currently logged
// in user", events.list's and events.get's reference), on routes that
// name it literally: the sync takes no place and can reach no one else's
// calendar, so connect runs it on the person's own connection whole, as
// Microsoft's. Its one reader is its owner, the primary calendar's ID in
// lower case, which every page reads from the person's calendar list
// (`calendarList/primary`), as the native sync did: attendees aren't
// readers, as core keeps the events in the owner's own store. A
// checkpoint carries the owner it was read for, and a page that finds
// the primary calendar under another ID (an address changed) lists again
// rather than go on with another calendar's sync token.
//
// How it reads (Calendar's "Synchronize resources efficiently",
// https://developers.google.com/workspace/calendar/api/guides/sync): a
// listing, page by page, whose last page gives a sync token; from then on,
// only what changed since that token, cancelled events included, which
// are the page's deleted IDs. A listing names none: a cancelled occurrence
// of a repeating event it lists is left out. A token Google no longer
// takes is a restart (`isTokenGone`). A repeating event is one item, its
// rule in its text; an exception to it is an item of its own.

const event = `${primaryEvents}/{item}`;

/**
 * The person's own entry for their primary calendar: its ID, the owner.
 * calendarList.get takes `primary` and needs only
 * `calendar.calendarlist.readonly`, which read own holds beside
 * `calendar.events.readonly`, the read action's.
 * https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/get
 */
const primaryEntry = `${apisHost}/calendar/v3/users/me/calendarList/primary`;

/**
 * Events asked of Google per page: at most what a sync's page answers, so
 * one of Google's pages is one page of the sync.
 */
const calendarPageSize = 100;

/**
 * What a page asks of each event: the fields its item takes, and the
 * page's tokens, by Google's partial response (`fields`, "with any request
 * that returns response data",
 * https://developers.google.com/workspace/calendar/api/guides/performance).
 * Whole events, descriptions and attendees included, could take a page of
 * 100 past what connect's egress reads of one answer. Sent on every
 * request, the listing's too: Google asks the same query of each.
 */
const listedFields =
  "items(id,status,etag,updated,summary),nextPageToken,nextSyncToken";

/**
 * Events whose content one call reads: one request each, within the
 * isolate's 50 requests a call. The rest are the Brain's to ask for again.
 */
const contentIds = 50;

/**
 * What an event's read asks of it: the fields `EventSchema` reads.
 * https://developers.google.com/workspace/calendar/api/guides/performance
 */
const eventFields =
  "id,status,etag,updated,summary,eventType,guestsCanModify,attendeesOmitted,creator(self),description,location,start,end,recurrence,recurringEventId,htmlLink,hangoutLink,conferenceData(entryPoints(entryPointType,uri)),organizer(email,displayName,self),attendees(email,displayName,self,responseStatus)";

/**
 * The content one read answers together, as JSON (`syncPageLimits
 * .contentBytes`): an event that would take it past this is left for the
 * Brain to ask for again.
 */
const maxReadBytes = 8 * 1024 * 1024;

const CalendarEntry = v.object({
  id: v.string(),
  primary: v.boolean().nullable().optional(),
});

/**
 * When an event starts or ends (Calendar's Events resource): a time with
 * its offset, or a whole day, and the IANA zone it is kept in.
 */
const Time = v
  .object({
    dateTime: v.string().nullable().optional(),
    date: v.string().nullable().optional(),
    timeZone: v.string().nullable().optional(),
  })
  .nullable()
  .optional();

const Person = v.object({
  self: v.boolean().nullable().optional(),
  responseStatus: v.string().nullable().optional(),
  email: v.string().nullable().optional(),
  displayName: v.string().nullable().optional(),
});

const ConferenceEntryPoint = v.object({
  entryPointType: v.string().nullable().optional(),
  uri: v.string().nullable().optional(),
});

const EventSchema = v.object({
  eventType: v.string().nullable().optional(),
  guestsCanModify: v.boolean().optional(),
  attendeesOmitted: v.boolean().optional(),
  creator: v.object({ self: v.boolean().optional() }).nullable().optional(),
  id: v.string(),
  status: v.string().nullable().optional(),
  etag: v.string().nullable().optional(),
  updated: v.string().nullable().optional(),
  summary: v.string().nullable().optional(),
  description: v.string().nullable().optional(),
  location: v.string().nullable().optional(),
  htmlLink: v.string().nullable().optional(),
  hangoutLink: v.string().nullable().optional(),
  conferenceData: v
    .object({
      entryPoints: v
        .array(ConferenceEntryPoint.nullable())
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
  start: Time,
  end: Time,
  recurrence: v.array(v.string()).nullable().optional(),
  recurringEventId: v.string().nullable().optional(),
  organizer: Person.nullable().optional(),
  attendees: v.array(Person.nullable()).nullable().optional(),
});
type CalendarEvent = Infer<typeof EventSchema>;

/** An event as a page lists it: the fields its item takes (`listedFields`). */
const ListedEvent = v.object({
  id: v.string(),
  status: v.string().nullable().optional(),
  etag: v.string().nullable().optional(),
  updated: v.string().nullable().optional(),
  summary: v.string().nullable().optional(),
});
type Listed = Infer<typeof ListedEvent>;

const EventsPage = v.object({
  items: v.array(ListedEvent).nullable().optional(),
  nextPageToken: v.string().nullable().optional(),
  nextSyncToken: v.string().nullable().optional(),
});

/**
 * Where a read goes on from, and whose primary calendar it reads (its
 * owner): the listing's next page, or the sync token its changes go on
 * from and, while they go over pages, their next page. Each is one
 * mode's whole checkpoint; an empty or mixed one is neither.
 */
const PositionSchema = v.union(
  v.object({
    listing: v.object({ owner: v.string().min(1), page: v.string().min(1) }),
  }),
  v.object({
    changes: v.object({
      owner: v.string().min(1),
      sync: v.string().min(1),
      page: v.string().min(1).optional(),
    }),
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
    throw new ToolError("Not a checkpoint of this sync", { code: "restart" });
  }
  return checked.value;
};

/** Google's reason `error` names, in lower case: matched whatever its case. */
const reasonOf = (error: unknown): string | undefined =>
  error instanceof ToolError ? error.reason?.toLowerCase() : undefined;

/**
 * Whether Google no longer takes the sync or page token the read sent: a
 * 410, the SDK's `gone`, with the reason Google gives it for a token it no
 * longer takes, `fullSyncRequired`, in any case
 * (https://developers.google.com/workspace/calendar/api/guides/errors).
 * `updatedMinTooLongAgo` answers an `updatedMin`, which this sync never
 * sends; `deleted` is a 410 of an event, not a token. A read that sent no
 * token, a listing's first page, has none to have lost: it fails, and is
 * read again from there, never a listing started over and over. Any other
 * failure fails the page.
 */
const isTokenGone = (error: unknown, sentToken: boolean): boolean =>
  sentToken &&
  error instanceof ToolError &&
  error.details?.code === "gone" &&
  reasonOf(error) === "fullsyncrequired";

// The event's text, as the native sync it replaced wrote it (`whenOf`,
// `personOf`, `line`, `textOf`).

/** When an event is, as its text says it, in its zone when Google names one. */
const whenOf = (time: Infer<typeof Time>): string => {
  const when = time?.dateTime ?? time?.date ?? "";
  const zone = time?.timeZone ?? "";
  return zone === "" ? when : `${when} (${zone})`;
};

/** A person as an event names them. */
const personOf = (person: Infer<typeof Person> | null): string => {
  const name = person?.displayName ?? "";
  const email = person?.email ?? "";
  return name === "" ? email : `${name} <${email}>`;
};

/**
 * An attendee as an event names them, always ending with `(<status>)` written
 * by this connector (`unknown` when Google reports none) so a display name
 * ending in parentheses (such as `Eve (accepted)`) can never fake an answer.
 */
const attendeeOf = (person: Infer<typeof Person> | null): string => {
  const label = personOf(person);
  if (label === "") {
    return "";
  }
  const status =
    (person?.responseStatus ?? "").replaceAll(/[\r\n]+/gu, " ").trim() ||
    "unknown";
  return `${label} (${status})`;
};

/** The video call URL on an event, from conferenceData or hangoutLink. */
const videoCallOf = (each: CalendarEvent): string | null => {
  const video = each.conferenceData?.entryPoints?.find(
    (entry) =>
      entry?.entryPointType === "video" &&
      typeof entry.uri === "string" &&
      entry.uri !== ""
  )?.uri;
  if (video !== undefined && video !== null && video !== "") {
    return video;
  }
  return each.hangoutLink ?? null;
};

/** The calendar owner's own answer to the event, when Google reports one. */
const myResponseOf = (each: CalendarEvent): string | null => {
  if (each.organizer?.self === true) {
    return "organizer";
  }
  // Only organizer.self can vouch for the calendar owner.
  const response = each.attendees?.find(
    (person) => person?.self === true
  )?.responseStatus;
  return response === "organizer" ? null : (response ?? null);
};

/** Folds line breaks to spaces so no header value can forge another header line. */
const oneLine = (value: string): string => value.replaceAll(/[\r\n]+/gu, " ");

/** A line of an event's text: none for an empty value. */
const line = (label: string, value: string | null | undefined): string[] => {
  if (value === null || value === undefined || value === "") {
    return [];
  }
  const clean = oneLine(value);
  return clean === "" ? [] : [`${label}: ${clean}`];
};

/** An event's text: what people read of it in their calendar. */
const textOf = (each: CalendarEvent): string =>
  [
    "Format: calendar-v2",
    `Title: ${oneLine(each.summary ?? "")}`,
    `Start: ${oneLine(whenOf(each.start))}`,
    `End: ${oneLine(whenOf(each.end))}`,
    ...(each.recurrence ?? []).flatMap((rule) => line("Repeats", rule)),
    ...line("Location", each.location),
    ...line("Video call", videoCallOf(each)),
    ...line("Link", each.htmlLink),
    ...line("Your response", myResponseOf(each)),
    ...line(
      "Organizer",
      each.organizer === null || each.organizer === undefined
        ? null
        : personOf(each.organizer)
    ),
    ...(each.attendees ?? []).flatMap((person) =>
      line("Attendee", attendeeOf(person))
    ),
    "",
    each.description ?? "",
  ].join("\n");

/**
 * The owner of the person's primary calendar, as its readers name them:
 * its ID, in lower case, once Google says the entry is their primary one.
 */
const ownerOf = async (api: Api): Promise<string> => {
  const entry = await api.get(primaryEntry, {
    query: { fields: "id,primary" },
    returns: CalendarEntry,
  });
  const owner = entry.id.toLowerCase();
  if (entry.primary !== true || owner === "") {
    throw new ToolError("This sync reads the person's own calendar only", {
      code: "failed",
    });
  }
  return owner;
};

/** One event as the Brain's item, its owner its one reader. */
const itemOf = (owner: string, each: Listed) => {
  const updated = each.updated ?? "";
  const rawVersion = each.etag ?? updated;
  return {
    id: each.id,
    kind: "event" as const,
    version: brainContentVersion(rawVersion),
    changedAt: updated,
    title: oneLine(each.summary ?? ""),
    readers: [{ kind: "account" as const, id: owner }],
    changedBy: null,
    partOf: null,
  };
};

/**
 * One page of the listing (no sync token) or of the changes since `sync`,
 * from Google's page `page`, for the owner `read` was read for (none on
 * a listing's first page), and where the next read goes on from.
 */
const eventsPage = async (
  api: Api,
  {
    owner: readFor,
    sync: since,
    page,
  }: { owner: string | null; sync: string | null; page: string | null }
): Promise<SyncPage<typeof brainItem>> => {
  const owner = await ownerOf(api);
  if (readFor !== null && readFor !== owner) {
    throw new ToolError("The person's primary calendar is another now", {
      code: "restart",
    });
  }
  let read: Infer<typeof EventsPage>;
  try {
    read = await api.get(primaryEvents, {
      query: {
        maxResults: calendarPageSize,
        fields: listedFields,
        syncToken: since ?? undefined,
        pageToken: page ?? undefined,
      },
      returns: EventsPage,
    });
  } catch (error) {
    if (isTokenGone(error, since !== null || page !== null)) {
      throw new ToolError("Calendar no longer has the changes from there", {
        code: "restart",
      });
    }
    throw error;
  }
  // One entry per event, as it last stood: changed and then cancelled is
  // cancelled.
  const latest = new Map((read.items ?? []).map((each) => [each.id, each]));
  const standing = [...latest.values()];
  const records = standing
    .filter(({ status }) => status !== "cancelled")
    .map((each) => itemOf(owner, each));
  const deleted =
    since === null
      ? []
      : standing
          .filter(({ status }) => status === "cancelled")
          .map(({ id }) => id);
  const next = read.nextPageToken ?? "";
  if (next !== "") {
    return {
      records,
      deleted,
      checkpoint: JSON.stringify(
        since === null
          ? { listing: { owner, page: next } }
          : { changes: { owner, sync: since, page: next } }
      ),
      hasMore: true,
    };
  }
  // The changes go on from the token the listing's last page gives, not
  // one taken before its first: Google's sync guide says "The information
  // needed for the server to generate a correct sync token is encoded in
  // the page token", so "You don't need to worry about any new entries
  // appearing while you are paginating --- they won't be missed"
  // (https://developers.google.com/workspace/calendar/api/guides/sync).
  const token = read.nextSyncToken ?? "";
  if (token === "") {
    throw new ToolError("Calendar's last page has no sync token", {
      code: "failed",
    });
  }
  return {
    records,
    deleted,
    checkpoint: JSON.stringify({ changes: { owner, sync: token } }),
    hasMore: false,
  };
};

/**
 * A value connect's egress sends as one segment of a path: no `/`, `\`,
 * `?`, `#`, `%`, `;` or `:`, not `.`, `..` or a batch endpoint's name.
 */
const PathSegment = v.string().segment();

/** Whether `id` can be read on its own path (`PathSegment`). */
const isPathSegment = (id: string): boolean => {
  const checked = PathSegment["~standard"].validate(id);
  return !(checked instanceof Promise) && checked.issues === undefined;
};

const isPending = (read: CalendarEvent): boolean =>
  Boolean(read.start?.dateTime) &&
  (read.recurrence?.length ?? 0) === 0 &&
  (read.recurringEventId ?? "") === "" &&
  read.organizer?.self !== true &&
  read.attendees?.find((person) => person?.self === true)?.responseStatus ===
    "needsAction";

// Google omits false flags and the attendee list for solo events. A null
// entry would disappear when factsOf builds the list for Home.
const isSelfAuthored = (read: CalendarEvent): boolean =>
  read.organizer?.self === true &&
  read.creator?.self === true &&
  read.eventType === "default" &&
  read.guestsCanModify !== true &&
  read.attendeesOmitted !== true &&
  read.attendees !== null &&
  read.attendees?.includes(null) !== true;

const factsOf = (read: CalendarEvent) =>
  eventAbout({
    at: Date.parse(read.start?.dateTime ?? read.start?.date ?? ""),
    end: Date.parse(read.end?.dateTime ?? read.end?.date ?? ""),
    allDay: Boolean(read.start?.date),
    title: oneLine(read.summary ?? ""),
    bodyLength: read.description?.length ?? 0,
    html: true,
    pending: isPending(read),
    organizer: read.organizer
      ? {
          name: read.organizer.displayName,
          address: read.organizer.email,
        }
      : null,
    attendees: (read.attendees ?? []).flatMap((attendee) =>
      attendee
        ? [
            {
              name: attendee.displayName,
              address: attendee.email,
              response: attendee.responseStatus,
            },
          ]
        : []
    ),
    myResponse: myResponseOf(read),
    selfAuthored: isSelfAuthored(read),
    location: read.location,
    joinUrl: videoCallOf(read),
    eventUrl: read.htmlLink,
  });

/**
 * An event's content: its text, or none once it is cancelled or gone
 * (Google answers 404, or 410 `deleted`, for an event deleted for good).
 * An event whose ID no path can carry has none either, unasked: `batch`
 * is an ID Google may give (base32hex, five long) and the name of a batch
 * endpoint, which the egress refuses; refused, it would fail the whole
 * read, every time it is asked for.
 */
const contentOf = async (api: Api, id: string): Promise<BrainContent> => {
  if (!isPathSegment(id)) {
    return { id, content: null };
  }
  try {
    const read = await api.get(event, {
      path: { item: id },
      query: { fields: eventFields },
      returns: EventSchema,
    });
    if (read.status === "cancelled") {
      return { id, content: null };
    }
    const about = factsOf(read);
    return {
      id,
      content: { type: "text", text: textOf(read) },
      ...(about === undefined ? {} : { about }),
    };
  } catch (error) {
    // Gone for good (404, or a 410 `deleted`), or past what connect's
    // egress reads of one answer, which no retry mends.
    if (
      error instanceof ToolError &&
      (error.details?.code === "not_found" ||
        error.details?.code === "too_large" ||
        (error.details?.code === "gone" && reasonOf(error) === "deleted"))
    ) {
      return { id, content: null };
    }
    throw error;
  }
};

/**
 * The fewest bytes an event's answer takes: none's (`null`). With less
 * room left, no event's answer fits, so none is asked for.
 */
const leastAnswerBytes = contentBytes(null);

/**
 * The content of `ids`, one event at a time, in order, until `deadline`
 * (ms since the epoch) or the read's `room` in bytes, while it can hold
 * an answer at all: an event takes one request. One that doesn't fit what
 * is left ends the read, unless it is
 * the first, which alone takes more than a read answers and so has none.
 * The IDs left out are the Brain's to ask for again.
 */
const contentsOf = async (
  api: Api,
  ids: readonly string[],
  { deadline, room, first }: { deadline: number; room: number; first: boolean }
): Promise<BrainContent[]> => {
  const [id, ...rest] = ids;
  if (id === undefined || Date.now() >= deadline || room < leastAnswerBytes) {
    return [];
  }
  const read = await contentOf(api, id);
  const size = contentBytes(read.content, read.about);
  if (size > room) {
    return first ? [{ id, content: null }] : [];
  }
  return [
    read,
    ...(await contentsOf(api, rest, {
      deadline,
      room: room - size,
      first: false,
    })),
  ];
};

/**
 * The person's own primary calendar: every event, its changes and
 * cancellations, read through `calendar.calendars.primary.events.list`.
 */
export const calendarItems = sync({
  description: "The events of a person's own calendar, for the Brain",
  action: calendarTools["calendar.calendars.primary.events.list"],
  routes: [`GET ${primaryEntry}`],
  record: brainItem,
  handler: async ({ api, checkpoint, mode }) => {
    const position = checkpoint === null ? null : positionOf(checkpoint);
    if (mode === "listing") {
      // A checkpoint of changes, read as a listing's: the caller asked wrong.
      if (position !== null && !("listing" in position)) {
        throw new Error("Not a listing's checkpoint");
      }
      return await eventsPage(api, {
        owner: position?.listing.owner ?? null,
        sync: null,
        page: position?.listing.page ?? null,
      });
    }
    if (position === null || !("changes" in position)) {
      throw new Error("Not a checkpoint of changes");
    }
    return await eventsPage(api, {
      owner: position.changes.owner,
      sync: position.changes.sync,
      page: position.changes.page ?? null,
    });
  },
  content: {
    routes: [`GET ${event}`],
    // By `primary`, as the pages read: the person's own calendar, and no
    // one else's, without a request of its own to say so.
    read: async ({ ids, deadline }, api) =>
      await contentsOf(api, ids.slice(0, contentIds), {
        deadline,
        room: maxReadBytes,
        first: true,
      }),
  },
});

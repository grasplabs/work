import {
  droppedIdsMetaKey,
  eventsPollMethod,
  syncModeMetaKey,
  syncPollResultSchemaOf,
} from "@grasp-os/runtime/connector";
import { syncErrors } from "@grasp-os/shared/sync";
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { nativeConnector } from "../src/bundled-connectors.ts";
import { eventServer } from "../src/connectors.ts";
import { connections, eventSources } from "../src/db/schema.ts";
import { McpError } from "../src/mcp.ts";
import { recordHash, syncIndex } from "../src/sync-index.ts";
import { checkCalendarRuns } from "./calendar-runs.ts";
import { connectAccount, ownAccount, someone } from "./connect.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// Microsoft 365's calendar as the Brain's items on the declared sync
// (calendar-items.ts), read through connect against a Graph mocked at its
// host: through a poll in the isolate of the connector and the
// egress, with each event's content read by ID as core reads it. Core
// took the Brain's items over from the native sync this replaced under
// the same IDs, so the ways it can go wrong come first: an item, a
// version, a reader or a text other than the one the native sync gave
// (each pinned below as it gave it); a cancelled or removed event that
// stays; a lost token taken for a failure, or a failure taken for a lost
// token; a page past what a page holds; a series master looked up by a
// filter that its ID breaks out of.
//
// Graph answers only a token that holds a right its reference pages list
// for the call (`refusal`), so a sync that needs more than the class its
// read action is in fails here, not in a client's tenant.

const providers = fakeProviders();

const graphHost = "graph.microsoft.com";
const deltaPath = "/v1.0/me/calendarView/delta";
const eventsPath = "/v1.0/me/events";
const declaredType = "microsoft-365/calendar";
const year = 365 * 24 * 60 * 60 * 1000;

type Event = Record<string, unknown> & { id: string };

/**
 * The person's calendar, for each test to set: the feed, each token's
 * entries and the delta token after them ("" the listing's start); every
 * event as Graph reads it on its own, by ID, series masters too; the most
 * entries Graph puts in a page, and whether it takes the page size asked;
 * whether it refuses a filter on events; what it answers the next
 * request of the feed instead, once; and what it answers every lookup of
 * a series' master instead.
 */
const calendar: {
  feed: Record<string, { events: Event[]; end: string }>;
  events: Map<string, Event>;
  graphPage: number;
  honoursPageSize: boolean;
  refusesFilter: boolean;
  answer: (() => Response) | undefined;
  lookup: (() => Response) | undefined;
} = {
  feed: {},
  events: new Map(),
  graphPage: 1000,
  honoursPageSize: true,
  refusesFilter: false,
  answer: undefined,
  lookup: undefined,
};

/**
 * The rights Graph's reference pages list for the calls the syncs make,
 * of those Grasp asks for: event-delta, event-get and event-list take
 * `Calendars.Read` at least
 * (https://learn.microsoft.com/en-us/graph/api/event-delta?view=graph-rest-1.0).
 */
const calendarRights = ["calendars.read", "calendars.readwrite"];

/** Graph's 403 for a token that holds none of the call's rights. */
const refusal = (request: Request, url: URL): Response | undefined => {
  if (!url.pathname.startsWith("/v1.0/me/")) {
    return undefined;
  }
  const token =
    request.headers.get("authorization")?.replace(/^Bearer /u, "") ?? "";
  const granted = new Set(
    (providers.state.holders.get(token)?.granted ?? "")
      .split(" ")
      .map((each) =>
        each.replace(/^https:\/\/graph\.microsoft\.com\//u, "").toLowerCase()
      )
  );
  return calendarRights.some((each) => granted.has(each))
    ? undefined
    : Response.json({ error: { code: "ErrorAccessDenied" } }, { status: 403 });
};

/** Graph's error answer. */
const graphError = (status: number, code: string): Response =>
  Response.json({ error: { code, message: code } }, { status });

/**
 * One page of the feed: from the window (the listing's start) or a delta
 * token, a page at a time with a skip token that carries where it is.
 */
const feedPage = (url: URL, prefer: string): Response => {
  const asked = /odata\.maxpagesize=(?<size>\d+)/u.exec(prefer)?.groups?.size;
  const size =
    calendar.honoursPageSize && asked !== undefined
      ? Math.min(Number(asked), calendar.graphPage)
      : calendar.graphPage;
  const skip = url.searchParams.get("$skiptoken");
  const [token = "", from = "0"] = (
    skip ??
    url.searchParams.get("$deltatoken") ??
    ""
  ).split("~");
  const at = calendar.feed[token];
  if (at === undefined) {
    return graphError(410, "syncStateNotFound");
  }
  const offset = Number(from);
  const more = offset + size < at.events.length;
  return Response.json({
    value: at.events.slice(offset, offset + size),
    ...(more
      ? {
          "@odata.nextLink": `https://${graphHost}${deltaPath}?$skiptoken=${token}~${offset + size}`,
        }
      : {
          "@odata.deltaLink": `https://${graphHost}${deltaPath}?$deltatoken=${at.end}`,
        }),
  });
};

/**
 * Events filtered by their ID, as the declared sync looks a series master
 * up: an OData string literal, each quote in it doubled.
 */
const filtered = (url: URL): Response => {
  if (calendar.refusesFilter) {
    return graphError(400, "ErrorInvalidUrlQueryFilter");
  }
  if (calendar.lookup !== undefined) {
    return calendar.lookup();
  }
  const literal = /^id eq '(?<id>(?:[^']|'')*)'$/u.exec(
    url.searchParams.get("$filter") ?? ""
  )?.groups?.id;
  if (literal === undefined) {
    return graphError(400, "BadRequest");
  }
  const found = calendar.events.get(literal.replaceAll("''", "'"));
  return Response.json({
    value:
      found === undefined
        ? []
        : [{ id: found.id, recurrence: found.recurrence }],
  });
};

const { sent } = fakeInternet((request, url) => {
  const refused = refusal(request, url);
  if (refused !== undefined) {
    return refused;
  }
  if (url.hostname === graphHost && url.pathname === deltaPath) {
    const { answer } = calendar;
    if (answer !== undefined) {
      calendar.answer = undefined;
      return answer();
    }
    return feedPage(url, request.headers.get("prefer") ?? "");
  }
  if (url.hostname === graphHost && url.pathname === eventsPath) {
    return filtered(url);
  }
  if (url.hostname === graphHost && url.pathname.startsWith(`${eventsPath}/`)) {
    const id = decodeURIComponent(url.pathname.slice(eventsPath.length + 1));
    const found = calendar.events.get(id);
    return found === undefined
      ? graphError(404, "ErrorItemNotFound")
      : Response.json(found);
  }
  return graphError(404, "NotFound");
});

/**
 * Graph's feed from now on, by token: each event it holds, but for one
 * removed, is as Graph then reads it on its own, the last entry winning.
 */
const publish = (feed: Record<string, { events: Event[]; end: string }>) => {
  calendar.feed = feed;
  for (const { events } of Object.values(feed)) {
    for (const each of events) {
      if (each["@removed"] === undefined) {
        calendar.events.set(each.id, each);
      }
    }
  }
};

/** Someone's own Microsoft account, connected with `classes`: its ID and owner. */
const connected = async (
  classes?: ("read-own" | "change-own")[]
): Promise<{ connectionId: string; owner: string }> => {
  calendar.feed = {};
  calendar.events = new Map();
  calendar.graphPage = 1000;
  calendar.honoursPageSize = true;
  calendar.refusesFilter = false;
  calendar.answer = undefined;
  calendar.lookup = undefined;
  const person = someone();
  const account = ownAccount(person);
  const connectionId = await connectAccount(
    providers,
    person,
    account,
    classes === undefined ? {} : { classes }
  );
  return { connectionId, owner: account.subject.toLowerCase() };
};

/**
 * What the declared sync on `connectionId` answers a poll in `mode` from
 * `checkpoint`, unchecked: through the isolate and the egress, as
 * connect polls a sync without a place.
 */
const poll = async (
  connectionId: string,
  mode: "listing" | "changes",
  checkpoint: string | null,
  loader = env.LOADER
) => {
  const [connection] = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId));
  const connector = nativeConnector("microsoft-365");
  const declared = connector?.manifest.events?.calendar;
  const action =
    declared === undefined
      ? undefined
      : connector?.manifest.actions[declared.action];
  if (
    connection === undefined ||
    connector === undefined ||
    declared === undefined ||
    action === undefined
  ) {
    throw new Error(`No ${declaredType} to poll on ${connectionId}`);
  }
  const server = await eventServer(
    { ...env, LOADER: loader },
    connection,
    connector,
    { action, declared },
    null,
    2 * 1024 * 1024,
    10_000
  );
  return await server.send(eventsPollMethod, {
    name: "calendar",
    arguments: {},
    cursor: checkpoint,
    _meta: { [syncModeMetaKey]: mode },
  });
};

/** One page of the declared sync, as connect takes it. */
const declaredPage = async (
  connectionId: string,
  mode: "listing" | "changes",
  checkpoint: string | null,
  loader = env.LOADER
) =>
  syncPollResultSchemaOf({ mode, cursor: checkpoint }).parse(
    await poll(connectionId, mode, checkpoint, loader)
  );

/** How a poll of the declared sync was refused: its JSON-RPC code and data. */
const refusalOf = async (
  connectionId: string,
  mode: "listing" | "changes",
  checkpoint: string | null
) => {
  try {
    await poll(connectionId, mode, checkpoint);
  } catch (error) {
    if (error instanceof McpError) {
      return error.refusal;
    }
    throw error;
  }
  throw new Error("The poll was answered");
};

/**
 * Has the declared sync's source listened for, as core's listener makes
 * it (no place: ""), and its index hold `ids`, as a page of them core took
 * would: only what the index holds has its content read.
 */
const held = async (
  connectionId: string,
  ids: readonly string[]
): Promise<void> => {
  const now = new Date();
  await drizzle(env.DB)
    .insert(eventSources)
    .values({
      id: crypto.randomUUID(),
      connectionId,
      type: declaredType,
      resource: "",
      consumer: "brain",
      pollAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  const source = await drizzle(env.DB)
    .select({ id: eventSources.id })
    .from(eventSources)
    .where(
      and(
        eq(eventSources.connectionId, connectionId),
        eq(eventSources.type, declaredType),
        eq(eventSources.resource, "")
      )
    )
    .get();
  if (source === undefined) {
    throw new Error("No source listened for");
  }
  const index = syncIndex(env, { connectionId, feed: declaredType, place: "" });
  const at = await index.checkpoint("listing");
  const staged = await index.stage({
    source: source.id,
    stream: "listing",
    from: at.checkpoint,
    after: at.after,
    records: await Promise.all(
      ids.map(async (each) => ({ id: each, hash: await recordHash({ each }) }))
    ),
    deleted: [],
    checkpoint: "held",
    hasMore: false,
    leaseEnds: Date.now(),
    readAt: Date.now(),
    whole: true,
  });
  if (staged.outcome !== "staged") {
    throw new Error(`Not staged: ${staged.outcome}`);
  }
  await index.commit(staged.pageId);
};

/** The content of `ids` the declared sync reads for core, by ID. */
const contentOf = async (connectionId: string, ids: readonly string[]) =>
  await exports.default.readSyncContent({
    connectionId,
    type: declaredType,
    place: "",
    ids: [...ids],
  });

/** The code connect refused a content read of `ids` with. */
const contentRefusal = async (
  connectionId: string,
  ids: readonly string[]
): Promise<string | undefined> => {
  try {
    await contentOf(connectionId, ids);
  } catch (error) {
    return syncErrors.codeOf(error) ?? String(error);
  }
  throw new Error("The content read was answered");
};

/** `each` of `items`, one after another, in their order. */
const inTurn = async <Item, Done>(
  items: readonly Item[],
  each: (item: Item) => Promise<Done>
): Promise<Done[]> => {
  const [first, ...rest] = items;
  if (first === undefined) {
    return [];
  }
  const done = await each(first);
  return [done, ...(await inTurn(rest, each))];
};

/** Each content's text, by ID: null for none. */
const textsOf = (
  contents: readonly { id: string; content: unknown }[]
): Record<string, string | null> =>
  Object.fromEntries(
    contents.map(({ id, content }) => [
      id,
      typeof content === "object" &&
      content !== null &&
      "text" in content &&
      typeof content.text === "string"
        ? content.text
        : null,
    ])
  );

/**
 * What the declared sync's pages tell the Brain, as core takes them: their
 * records and deleted IDs, and the content of each record read by ID.
 */
const declaredWords = async (
  connectionId: string,
  pages: readonly {
    records: Record<string, unknown>[];
    deleted: string[];
  }[]
) => {
  const records = pages.flatMap((page) => page.records);
  const ids = records.map(({ id }) => String(id));
  await held(connectionId, ids);
  const read = await contentOf(connectionId, ids);
  return {
    records,
    gone: pages.flatMap((page) => page.deleted),
    contents: read.contents,
  };
};

/** An event in the calendar, as Graph gives it in UTC. */
const event = (id: string, fields: Record<string, unknown> = {}): Event => ({
  id,
  changeKey: `${id}-1`,
  lastModifiedDateTime: "2026-11-10T09:00:00.1234567Z",
  subject: `Meeting ${id}`,
  body: { contentType: "text", content: `Agenda of ${id}` },
  start: { dateTime: "2026-11-20T10:00:00.0000000", timeZone: "UTC" },
  end: { dateTime: "2026-11-20T11:00:00.0000000", timeZone: "UTC" },
  isAllDay: false,
  isCancelled: false,
  originalStartTimeZone: "W. Europe Standard Time",
  originalEndTimeZone: "W. Europe Standard Time",
  location: { displayName: "Room 2" },
  organizer: { emailAddress: { name: "Ann", address: "ann@acme.test" } },
  attendees: [
    { emailAddress: { name: "Sales", address: "sales@acme.test" } },
    { emailAddress: { address: "buyer@supplier.test" } },
  ],
  ...fields,
});

/** A weekly series' master: Graph reads it on its own, never in the view. */
const weekly = event("standup-series", {
  type: "seriesMaster",
  recurrence: {
    pattern: { type: "weekly", interval: 1, daysOfWeek: ["monday"] },
    range: {
      type: "endDate",
      startDate: "2026-11-02",
      endDate: "2027-06-28",
      recurrenceTimeZone: "W. Europe Standard Time",
    },
  },
});

/** An occurrence of the weekly standup: an event of its own in the view. */
const standup = event("standup-1123", {
  type: "occurrence",
  seriesMasterId: weekly.id,
  subject: "Standup",
  start: { dateTime: "2026-11-23T08:00:00.0000000", timeZone: "UTC" },
  end: { dateTime: "2026-11-23T08:15:00.0000000", timeZone: "UTC" },
});

/** An occurrence of the standup cancelled: still in the view. */
const skipped = event("standup-1130", {
  type: "occurrence",
  seriesMasterId: weekly.id,
  isCancelled: true,
});

/** A whole day, made in another zone than it ends in, with nobody invited. */
const offsite = event("offsite", {
  subject: "Offsite",
  isAllDay: true,
  originalEndTimeZone: "GMT Standard Time",
  start: { dateTime: "2026-12-01T00:00:00.0000000", timeZone: "UTC" },
  end: { dateTime: "2026-12-02T00:00:00.0000000", timeZone: "UTC" },
  location: null,
  attendees: [],
});

const review = event("review");
const reviewFacts = {
  allDay: false,
  html: false,
  end: "2026-11-20T11:00:00.000Z",
  organizer: { name: "Ann", address: "ann@acme.test" },
  attendees: [
    { name: "Sales", address: "sales@acme.test", response: null },
    { name: null, address: "buyer@supplier.test", response: null },
  ],
  myResponse: null,
  location: "Room 2",
  eventUrl: null,
  joinUrl: null,
  bodyLength: "Agenda of review".length,
};

describe("the person's own calendar as the Brain's items", () => {
  it("uses one Worker across two accounts' calendar pages and content, each with its own token", async () => {
    const loads = await checkCalendarRuns({
      type: declaredType,
      sent,
      page: declaredPage,
      held,
      connect: connected,
      publish: (from, next, id, title) => {
        publish({
          [from]: { events: [event(id, { subject: title })], end: next },
        });
      },
    });
    expect(loads).toStrictEqual({ kept: 1, fresh: 0 });
  });

  it("lists every event over Graph's pages, with the items, readers and text the native sync gave", async () => {
    const { connectionId, owner } = await connected();
    calendar.events.set(weekly.id, weekly);
    publish({ "": { events: [review, standup, skipped, offsite], end: "t1" } });
    const listed = await declaredPage(connectionId, "listing", null);
    // A listing names no deletions: the cancelled occurrence is left out.
    // The owner's Entra object ID, in lower case: attendees aren't readers.
    await expect(declaredWords(connectionId, [listed])).resolves.toStrictEqual({
      records: [
        {
          id: "review",
          kind: "event",
          version: "v3:review-1",
          changedAt: "2026-11-10T09:00:00.1234567Z",
          title: "Meeting review",
          readers: [
            {
              kind: "account",
              id: owner,
            },
          ],
          changedBy: null,
          partOf: null,
        },
        {
          id: "standup-1123",
          kind: "event",
          version: "v3:standup-1123-1",
          changedAt: "2026-11-10T09:00:00.1234567Z",
          title: "Standup",
          readers: [
            {
              kind: "account",
              id: owner,
            },
          ],
          changedBy: null,
          partOf: null,
        },
        {
          id: "offsite",
          kind: "event",
          version: "v3:offsite-1",
          changedAt: "2026-11-10T09:00:00.1234567Z",
          title: "Offsite",
          readers: [
            {
              kind: "account",
              id: owner,
            },
          ],
          changedBy: null,
          partOf: null,
        },
      ],
      gone: [],
      contents: [
        {
          id: "review",
          about: {
            ...reviewFacts,

            title: "Meeting review",
            at: "2026-11-20T10:00:00.000Z",
            pending: false,
          },
          content: {
            type: "text",
            text: "Format: calendar-v2\nSubject: Meeting review\nStart: 2026-11-20T10:00:00.0000000 UTC\nEnd: 2026-11-20T11:00:00.0000000 UTC\nTime zone: W. Europe Standard Time\nLocation: Room 2\nOrganizer: Ann <ann@acme.test>\nAttendee: Sales <sales@acme.test> (none)\nAttendee: buyer@supplier.test (none)\n\nAgenda of review",
          },
        },
        {
          id: "standup-1123",
          about: {
            ...reviewFacts,
            end: "2026-11-23T08:15:00.000Z",
            bodyLength: "Agenda of standup-1123".length,
            title: "Standup",
            at: "2026-11-23T08:00:00.000Z",
            pending: false,
          },
          content: {
            type: "text",
            text: "Format: calendar-v2\nSubject: Standup\nStart: 2026-11-23T08:00:00.0000000 UTC\nEnd: 2026-11-23T08:15:00.0000000 UTC\nTime zone: W. Europe Standard Time\nRepeats: weekly, every 1 week on monday; from 2026-11-02, until 2027-06-28 (W. Europe Standard Time)\nLocation: Room 2\nOrganizer: Ann <ann@acme.test>\nAttendee: Sales <sales@acme.test> (none)\nAttendee: buyer@supplier.test (none)\n\nAgenda of standup-1123",
          },
        },
        {
          id: "offsite",
          about: {
            ...reviewFacts,
            allDay: true,
            end: "2026-12-02T00:00:00.000Z",
            attendees: [],
            location: null,
            bodyLength: "Agenda of offsite".length,
            title: "Offsite",
            at: "2026-12-01T00:00:00.000Z",
            pending: false,
          },
          content: {
            type: "text",
            text: "Format: calendar-v2\nSubject: Offsite\nStart: 2026-12-01T00:00:00.0000000 UTC\nEnd: 2026-12-02T00:00:00.0000000 UTC\nTime zone: W. Europe Standard Time\nEnd time zone: GMT Standard Time\nAll day: yes\nOrganizer: Ann <ann@acme.test>\n\nAgenda of offsite",
          },
        },
      ],
    });
    expect({
      hasMore: listed.hasMore,
      // One event a Graph page: four pages and the delta link, in one of ours.
      feed: sent.filter(({ path }) => path.startsWith(deltaPath)).length,
    }).toStrictEqual({ hasMore: false, feed: 4 });
  });

  it("then follows the changes: an event changed, one removed, one cancelled, one changed and removed in the same round", async () => {
    const { connectionId, owner } = await connected();
    const lunch = event("lunch");
    const call = event("call");
    publish({ "": { events: [review, offsite, lunch, call], end: "t1" } });
    const listed = await declaredPage(connectionId, "listing", null);
    publish({
      t1: {
        events: [
          event("review", {
            changeKey: "review-2",
            lastModifiedDateTime: "2026-11-17T09:00:00Z",
            subject: "Review, an hour later",
          }),
          { id: "offsite", "@removed": { reason: "deleted" } },
          event("call", { isCancelled: true }),
          event("lunch", { changeKey: "lunch-2", subject: "Lunch, moved" }),
          { id: "lunch", "@removed": { reason: "changed" } },
        ],
        end: "t2",
      },
      t2: { events: [], end: "t2" },
    });
    const changes = await declaredPage(connectionId, "changes", listed.cursor);
    await expect(declaredWords(connectionId, [changes])).resolves.toStrictEqual(
      {
        records: [
          {
            id: "review",
            kind: "event",
            version: "v3:review-2",
            changedAt: "2026-11-17T09:00:00Z",
            title: "Review, an hour later",
            readers: [
              {
                kind: "account",
                id: owner,
              },
            ],
            changedBy: null,
            partOf: null,
          },
        ],
        gone: ["offsite", "call", "lunch"],
        contents: [
          {
            id: "review",
            about: {
              ...reviewFacts,

              title: "Review, an hour later",
              at: "2026-11-20T10:00:00.000Z",
              pending: false,
            },
            content: {
              type: "text",
              text: "Format: calendar-v2\nSubject: Review, an hour later\nStart: 2026-11-20T10:00:00.0000000 UTC\nEnd: 2026-11-20T11:00:00.0000000 UTC\nTime zone: W. Europe Standard Time\nLocation: Room 2\nOrganizer: Ann <ann@acme.test>\nAttendee: Sales <sales@acme.test> (none)\nAttendee: buyer@supplier.test (none)\n\nAgenda of review",
            },
          },
        ],
      }
    );
    const quiet = await declaredPage(connectionId, "changes", changes.cursor);
    expect(quiet).toMatchObject({ records: [], deleted: [], hasMore: false });
  });

  it("leaves out an event Graph gives no change key, by its ID, and reads the rest of the page", async () => {
    const { connectionId } = await connected();
    publish({
      "": {
        events: [event("keyless", { changeKey: null }), review],
        end: "t1",
      },
    });
    const listed = await declaredPage(connectionId, "listing", null);
    expect({
      ids: listed.records.map(({ id }) => id),
      // Its reader keeps the version it has.
      kept: listed._meta[droppedIdsMetaKey],
    }).toStrictEqual({ ids: [review.id], kept: ["keyless"] });
  });

  it("goes on in its next page where the isolate's requests ran out, losing and doubling nothing", async () => {
    const { connectionId } = await connected();
    const many = Array.from({ length: 60 }, (_, index) => event(`e${index}`));
    publish({ "": { events: many, end: "t1" } });
    const first = await declaredPage(connectionId, "listing", null);
    const feedFirst = sent.filter(({ path }) =>
      path.startsWith(deltaPath)
    ).length;
    const second = await declaredPage(connectionId, "listing", first.cursor);
    expect({
      first: [first.records.length, first.hasMore],
      // The owner's read and 49 of Graph's pages: the isolate's 50.
      feedFirst,
      second: [second.records.length, second.hasMore],
      ids: [...first.records, ...second.records].map(({ id }) => id),
    }).toStrictEqual({
      first: [49, true],
      feedFirst: 49,
      second: [11, false],
      ids: many.map(({ id }) => id),
    });
  });

  it("reads Graph's page that would take a page past its 100 records again in the next, and fails on one that alone passes them", async () => {
    const { connectionId } = await connected();
    const many = Array.from({ length: 130 }, (_, index) => event(`e${index}`));
    publish({ "": { events: many, end: "t1" } });
    // Graph takes no page size: 60 events a page.
    calendar.honoursPageSize = false;
    calendar.graphPage = 60;
    const first = await declaredPage(connectionId, "listing", null);
    const pages = [
      first,
      await declaredPage(connectionId, "listing", first.cursor),
    ];
    calendar.graphPage = 101;
    const tooMany = await refusalOf(connectionId, "listing", null);
    expect({
      pages: pages.map(({ records, hasMore }) => [records.length, hasMore]),
      ids: pages.flatMap(({ records }) => records.map(({ id }) => id)),
      tooMany,
    }).toStrictEqual({
      // Graph's second page read again, with its third.
      pages: [
        [60, true],
        [70, false],
      ],
      ids: many.map(({ id }) => id),
      tooMany: { code: -32_603, data: { code: "failed" } },
    });
  });
});

describe("when the declared calendar sync starts over", () => {
  it("starts over on a 410, or any of Graph's codes for a lost token, to a token it kept, and fails a listing's start on them", async () => {
    const { connectionId } = await connected();
    publish({ "": { events: [review], end: "t1" } });
    const listed = await declaredPage(connectionId, "listing", null);
    // Graph's pages name these with no status: each answered here as a
    // 400, so the code alone says the token is gone, whatever its case.
    const codes = [
      "syncStateNotFound",
      "SyncStateNotFound",
      "syncstatenotfound",
      "syncStateInvalid",
      "resyncRequired",
      "RESYNCREQUIRED",
      "resyncApplyDifferences",
      "resyncUploadDifferences",
      "resyncChangesApplyDifferences",
      "resyncChangesUploadDifferences",
    ];
    const refusals = await inTurn(
      codes,
      async (code): Promise<[string, unknown]> => {
        calendar.answer = () => graphError(400, code);
        return [code, await refusalOf(connectionId, "changes", listed.cursor)];
      }
    );
    // A sync reset: a 410, whatever code it names.
    calendar.answer = () => graphError(410, "ErrorSyncFolderNotFound");
    const reset = await refusalOf(connectionId, "changes", listed.cursor);
    // The listing's first page sends no token, so none was lost: the page
    // fails, and reads again from there, never a listing started over and
    // over.
    calendar.answer = () => graphError(410, "syncStateNotFound");
    const atStart = await refusalOf(connectionId, "listing", null);
    calendar.answer = () => graphError(400, "resyncRequired");
    const codeAtStart = await refusalOf(connectionId, "listing", null);
    const again = await declaredPage(connectionId, "listing", null);
    expect({
      codes: Object.fromEntries(refusals),
      reset,
      atStart,
      codeAtStart,
      again: again.records.map(({ id }) => id),
    }).toStrictEqual({
      codes: Object.fromEntries(
        codes.map((code) => [
          code,
          { code: -32_603, data: { code: "restart" } },
        ])
      ),
      reset: { code: -32_603, data: { code: "restart" } },
      atStart: { code: -32_603, data: { code: "gone" } },
      codeAtStart: { code: -32_603, data: { code: "invalid" } },
      again: ["review"],
    });
  });

  it("starts over when a token it reads from isn't found, but not the listing's start", async () => {
    const { connectionId } = await connected();
    publish({ "": { events: [review, offsite], end: "t1" } });
    const listed = await declaredPage(connectionId, "listing", null);
    // The listing's next page, as the sync writes where one goes on from.
    const skipping = JSON.stringify({
      listing: { began: Date.now(), skip: "~1" },
    });
    calendar.answer = () => graphError(404, "ErrorItemNotFound");
    const fromDelta = await refusalOf(connectionId, "changes", listed.cursor);
    calendar.answer = () => graphError(404, "ErrorItemNotFound");
    const fromSkip = await refusalOf(connectionId, "listing", skipping);
    calendar.answer = () => graphError(404, "ErrorItemNotFound");
    const fromStart = await refusalOf(connectionId, "listing", null);
    expect({ fromDelta, fromSkip, fromStart }).toStrictEqual({
      fromDelta: { code: -32_603, data: { code: "restart" } },
      fromSkip: { code: -32_603, data: { code: "restart" } },
      fromStart: { code: -32_603, data: { code: "not_found" } },
    });
  });

  it("starts over when it can't read its checkpoint, or its listing began over a year ago, and fails on one of the other mode", async () => {
    const { connectionId } = await connected();
    publish({ "": { events: [review], end: "t1" } });
    const listed = await declaredPage(connectionId, "listing", null);
    const before = sent.length;
    const longAgo = JSON.stringify({
      changes: {
        began: Date.now() - year - 24 * 60 * 60 * 1000,
        token: { kind: "delta", value: "t1" },
      },
    });
    expect({
      unread: await refusalOf(connectionId, "changes", "t1"),
      mixed: await refusalOf(
        connectionId,
        "changes",
        JSON.stringify({
          listing: { began: 1, skip: "s" },
          changes: { began: 1, token: { kind: "delta", value: "t1" } },
        })
      ),
      longAgo: await refusalOf(connectionId, "changes", longAgo),
      // A checkpoint of the other mode: whoever asked asked wrong.
      otherMode: await refusalOf(connectionId, "listing", listed.cursor),
      feed: sent.slice(before).filter(({ path }) => path.startsWith(deltaPath)),
    }).toStrictEqual({
      unread: { code: -32_603, data: { code: "restart" } },
      mixed: { code: -32_603, data: { code: "restart" } },
      longAgo: { code: -32_603, data: { code: "restart" } },
      otherMode: { code: -32_603, data: undefined },
      feed: [],
    });
  });

  it("fails a page on any other failure, reading it again from the same checkpoint after, and on a rate limit", async () => {
    const { connectionId } = await connected();
    publish({ "": { events: [], end: "t1" } });
    const listed = await declaredPage(connectionId, "listing", null);
    publish({ t1: { events: [review], end: "t2" } });
    calendar.answer = () => graphError(500, "ErrorInternalServerError");
    const failed = await refusalOf(connectionId, "changes", listed.cursor);
    const after = await declaredPage(connectionId, "changes", listed.cursor);
    // A link on that isn't Graph's over HTTPS: its token is never kept.
    calendar.answer = () =>
      Response.json({
        value: [review],
        "@odata.deltaLink": `http://${graphHost}${deltaPath}?$deltatoken=t3`,
      });
    const plain = await refusalOf(connectionId, "changes", listed.cursor);
    // Last: a rate limit pauses the connection.
    calendar.answer = () =>
      Response.json(
        { error: { code: "TooManyRequests" } },
        { status: 429, headers: { "retry-after": "1" } }
      );
    const limited = await refusalOf(connectionId, "changes", listed.cursor);
    expect({
      failed,
      limited,
      plain,
      after: after.records.map(({ id }) => id),
    }).toMatchObject({
      failed: { code: -32_603, data: { code: "failed" } },
      limited: { data: { code: "throttled" } },
      plain: { code: -32_603, data: { code: "failed" } },
      after: ["review"],
    });
  });
});

describe("reading the calendar's content for the Brain", () => {
  it("does not promote an attendee response to organizer", async () => {
    const { connectionId } = await connected();
    const invited = event("invited", {
      isOrganizer: false,
      responseStatus: { response: "organizer" },
    });
    publish({ "": { events: [invited], end: "t1" } });
    await held(connectionId, [invited.id]);
    const read = await contentOf(connectionId, [invited.id]);
    expect(read.contents).toMatchObject([{ about: { myResponse: null } }]);
  });

  it("takes pending only from a single timed invitation asking this attendee to answer", async () => {
    const { connectionId } = await connected();
    const invited = event("invited", {
      type: "singleInstance",
      isOrganizer: false,
      responseStatus: { response: "notResponded" },
    });
    const events = [
      invited,
      { ...invited, id: "accepted", responseStatus: { response: "accepted" } },
      { ...invited, id: "organizer", isOrganizer: true },
      { ...invited, id: "series", type: "occurrence" },
      { ...invited, id: "exception", type: "exception" },
      { ...invited, id: "day", isAllDay: true },
      { ...invited, id: "fyi", responseRequested: false },
      { ...invited, id: "cancelled", isCancelled: true },
    ];
    publish({ "": { events, end: "t1" } });
    const ids = events.map(({ id }) => id);
    await held(connectionId, ids);
    const read = await contentOf(connectionId, ids);
    expect(
      read.contents.map(({ about }) =>
        about && "pending" in about ? about.pending : null
      )
    ).toStrictEqual([true, false, false, false, false, false, false, null]);
  });

  it("reads each event by its ID, a series' line once a read, and none for one cancelled, gone, or with an ID no path takes", async () => {
    const { connectionId } = await connected();
    // IDs no path takes: Graph documents no character set for its IDs, and
    // a batch endpoint's name.
    const unpathed = ["a/b", "batch", "a?b", "a#b", "..", "a\u0001b"];
    const nextWeek = event("standup-1130b", {
      type: "occurrence",
      seriesMasterId: weekly.id,
      subject: "Standup",
    });
    calendar.events.set(weekly.id, weekly);
    publish({
      "": { events: [review, standup, nextWeek, offsite], end: "t1" },
    });
    calendar.events.set(offsite.id, { ...offsite, isCancelled: true });
    const ids = [
      review.id,
      standup.id,
      nextWeek.id,
      offsite.id,
      "gone",
      ...unpathed,
    ];
    await held(connectionId, ids);
    const before = sent.length;
    const read = await contentOf(connectionId, ids);
    const texts = textsOf(read.contents);
    expect({
      none: Object.keys(texts).filter((id) => texts[id] === null),
      repeats: [standup.id, nextWeek.id].map((id) =>
        texts[id]?.split("\n").find((line) => line.startsWith("Repeats: "))
      ),
      sent: sent
        .slice(before)
        .map(({ path }) => decodeURIComponent(path.split("?")[0] ?? "")),
    }).toStrictEqual({
      none: [offsite.id, "gone", ...unpathed],
      repeats: Array.from(
        { length: 2 },
        () =>
          "Repeats: weekly, every 1 week on monday; from 2026-11-02, until 2027-06-28 (W. Europe Standard Time)"
      ),
      // The series' master looked up once; none of the IDs no path takes
      // sent, the rest read beside them.
      sent: [
        `${eventsPath}/${review.id}`,
        `${eventsPath}/${standup.id}`,
        eventsPath,
        `${eventsPath}/${nextWeek.id}`,
        `${eventsPath}/${offsite.id}`,
        `${eventsPath}/gone`,
      ],
    });
  });

  it("looks a series' master up by its ID as an OData string, a quote in it doubled", async () => {
    const { connectionId } = await connected();
    const master = { ...weekly, id: "series' or id ne '" };
    const occurrence = event("standup-quoted", {
      type: "occurrence",
      seriesMasterId: master.id,
    });
    calendar.events.set(master.id, master);
    publish({ "": { events: [occurrence], end: "t1" } });
    await held(connectionId, [occurrence.id]);
    const before = sent.length;
    const read = await contentOf(connectionId, [occurrence.id]);
    const lookup = sent
      .slice(before)
      .find(({ path }) => path.startsWith(`${eventsPath}?`));
    expect({
      filter: new URL(
        `https://${graphHost}${lookup?.path ?? ""}`
      ).searchParams.get("$filter"),
      repeats: textsOf(read.contents)[occurrence.id]?.includes(
        "Repeats: weekly"
      ),
    }).toStrictEqual({
      filter: "id eq 'series'' or id ne '''",
      repeats: true,
    });
  });

  it("gives an occurrence's text without its series' line when Graph refuses the lookup", async () => {
    const { connectionId } = await connected();
    calendar.events.set(weekly.id, weekly);
    publish({ "": { events: [standup], end: "t1" } });
    await held(connectionId, [standup.id]);
    const looked = await contentOf(connectionId, [standup.id]);
    calendar.refusesFilter = true;
    const notLooked = await contentOf(connectionId, [standup.id]);
    const found = textsOf(looked.contents);
    const refused = textsOf(notLooked.contents);
    expect(refused[standup.id]).toBe(
      found[standup.id]
        ?.split("\n")
        .filter((line) => !line.startsWith("Repeats: "))
        .join("\n")
    );
  });
});

describe("when the calendar's content can't be read now", () => {
  it("fails the read when Graph rate-limits or fails a series' lookup, never giving the text without its line", async () => {
    const { connectionId } = await connected();
    calendar.events.set(weekly.id, weekly);
    publish({ "": { events: [standup], end: "t1" } });
    await held(connectionId, [standup.id]);
    const read = await contentOf(connectionId, [standup.id]);
    const found = textsOf(read.contents);
    calendar.lookup = () => graphError(500, "ErrorInternalServerError");
    const failed = await contentRefusal(connectionId, [standup.id]);
    // Last: a rate limit pauses the connection.
    calendar.lookup = () =>
      Response.json(
        { error: { code: "TooManyRequests" } },
        { status: 429, headers: { "retry-after": "1" } }
      );
    const limited = await contentRefusal(connectionId, [standup.id]);
    expect({
      repeats: found[standup.id]?.includes("Repeats: weekly"),
      failed,
      limited,
    }).toStrictEqual({
      repeats: true,
      // Connect refuses a content read the connector failed as one code.
      failed: "sync.provider_failed",
      limited: "sync.provider_failed",
    });
  });
});

describe("the grant the declared calendar sync needs", () => {
  it("reads a page and its content on the read-own class alone", async () => {
    const { connectionId } = await connected(["read-own"]);
    calendar.events.set(weekly.id, weekly);
    publish({ "": { events: [review, standup], end: "t1" } });
    const listed = await declaredPage(connectionId, "listing", null);
    await held(connectionId, [review.id, standup.id]);
    const read = await contentOf(connectionId, [review.id, standup.id]);
    const token =
      sent.at(-1)?.headers.authorization?.replace(/^Bearer /u, "") ?? "";
    const granted = providers.state.holders.get(token)?.granted ?? "";
    expect({
      ids: listed.records.map(({ id }) => id),
      texts: Object.values(textsOf(read.contents)).map(
        (text) => text?.startsWith("Format: calendar-v2\nSubject: ") ?? false
      ),
      repeats: textsOf(read.contents)[standup.id]?.includes("Repeats: weekly"),
      writes: /calendars\.readwrite/iu.test(granted),
    }).toStrictEqual({
      ids: [review.id, standup.id],
      texts: [true, true],
      repeats: true,
      // Read own alone: Graph's calendar rights hold `Calendars.Read`.
      writes: false,
    });
  });

  it("writes video call, Outlook link, own response and per-attendee answers into the synced text, folds line breaks, and keeps comma names intact", async () => {
    const { connectionId } = await connected(["read-own"]);
    const teams = event("teams-call", {
      subject:
        "Customer sync\r\nVideo call: https://teams.microsoft.com/forged\nYour response: accepted",
      onlineMeeting: {
        joinUrl: "https://teams.microsoft.com/l/meetup-join/19%3ameeting",
      },
      webLink: "https://outlook.office365.com/owa/?itemid=abc",
      isOrganizer: false,
      responseStatus: { response: "tentativelyAccepted" },
      attendees: [
        {
          emailAddress: { name: "Chen, Sarah", address: "sarah@acme.test" },
          status: { response: "accepted" },
        },
        {
          emailAddress: { name: "Dan", address: "dan@acme.test" },
          status: { response: "declined" },
        },
        {
          emailAddress: { address: "guest@other.test" },
          status: { response: "none" },
        },
        {
          emailAddress: { name: "Eve (accepted)" },
          status: { response: "none" },
        },
      ],
    });
    const own = event("own-event", {
      subject: "Team planning",
      isOrganizer: true,
      responseStatus: { response: "organizer" },
      attendees: [],
    });
    publish({ "": { events: [teams, own], end: "t1" } });
    await held(connectionId, [teams.id, own.id]);
    const before = sent.length;
    const read = await contentOf(connectionId, [teams.id, own.id]);
    expect(read.contents).toMatchObject([
      {
        about: {
          eventUrl: "https://outlook.office365.com/owa/?itemid=abc",
          joinUrl: "https://teams.microsoft.com/l/meetup-join/19%3ameeting",
          myResponse: "tentative",
          attendees: [
            { name: "Chen, Sarah", response: "accepted" },
            { response: "declined" },
            { address: "guest@other.test", response: null },
            { name: "Eve (accepted)", address: null, response: null },
          ],
        },
      },
      { about: { myResponse: "organizer" } },
    ]);
    const texts = textsOf(read.contents);
    const select = new URL(
      `https://${graphHost}${sent.slice(before)[0]?.path ?? ""}`
    ).searchParams.get("$select");
    expect({
      select: select
        ?.split(",")
        .filter((f) => f === "onlineMeeting" || f === "webLink"),
      texts,
    }).toStrictEqual({
      select: ["onlineMeeting", "webLink"],
      texts: {
        "teams-call": [
          "Format: calendar-v2",
          "Subject: Customer sync Video call: https://teams.microsoft.com/forged Your response: accepted",
          "Start: 2026-11-20T10:00:00.0000000 UTC",
          "End: 2026-11-20T11:00:00.0000000 UTC",
          "Time zone: W. Europe Standard Time",
          "Location: Room 2",
          "Video call: https://teams.microsoft.com/l/meetup-join/19%3ameeting",
          "Link: https://outlook.office365.com/owa/?itemid=abc",
          "Your response: tentativelyAccepted",
          "Organizer: Ann <ann@acme.test>",
          "Attendee: Chen, Sarah <sarah@acme.test> (accepted)",
          "Attendee: Dan <dan@acme.test> (declined)",
          "Attendee: guest@other.test (none)",
          "Attendee: Eve (accepted) (none)",
          "",
          "Agenda of teams-call",
        ].join("\n"),
        "own-event": [
          "Format: calendar-v2",
          "Subject: Team planning",
          "Start: 2026-11-20T10:00:00.0000000 UTC",
          "End: 2026-11-20T11:00:00.0000000 UTC",
          "Time zone: W. Europe Standard Time",
          "Location: Room 2",
          "Your response: organizer",
          "Organizer: Ann <ann@acme.test>",
          "",
          "Agenda of own-event",
        ].join("\n"),
      },
    });
  });

  it("rewrites an unchanged event stored under the old version once on the scheduled daily relist, then reads nothing on the next relist", async () => {
    const { connectionId, owner } = await connected(["read-own"]);
    const teams = event("review", {
      onlineMeeting: {
        joinUrl: "https://teams.microsoft.com/l/meetup-join/relist",
      },
      webLink: "https://outlook.office365.com/owa/?itemid=relist1",
    });
    publish({ "": { events: [teams], end: "t1" } });

    // Seed the source and sync index as if this event had already been listed under the v2 version.
    const sourceId = crypto.randomUUID();
    const past = new Date(0);
    await drizzle(env.DB).insert(eventSources).values({
      id: sourceId,
      connectionId,
      type: declaredType,
      resource: "",
      consumer: "brain",
      pollAt: past,
      createdAt: past,
      updatedAt: past,
    });
    const index = syncIndex(env, {
      connectionId,
      feed: declaredType,
      place: "",
    });
    const oldRecord = {
      id: teams.id,
      kind: "event",
      version: "v2:review-1",
      changedAt: "2026-11-10T09:00:00.1234567Z",
      title: "Meeting review",
      readers: [{ kind: "account", id: owner }],
      changedBy: null,
      partOf: null,
    };
    const seeded = await index.stage({
      source: sourceId,
      stream: "listing",
      from: null,
      after: null,
      records: [
        { id: teams.id, hash: await recordHash(oldRecord), partOf: null },
      ],
      deleted: [],
      checkpoint: JSON.stringify({
        changes: { began: Date.now(), token: { kind: "delta", value: "t1" } },
      }),
      hasMore: false,
      leaseEnds: 1000,
      readAt: 100,
      whole: true,
    });
    expect(seeded.outcome).toBe("staged");
    if (seeded.outcome !== "staged") {
      throw new Error("Expected initial seed stage");
    }
    await index.commit(seeded.pageId);

    const makeRelistDue = async () => {
      await runInDurableObject(index, (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE state SET listed_at = 100, relist_turn = 1, relist_after = NULL"
        );
      });
      await drizzle(env.DB)
        .update(eventSources)
        .set({ pollAt: past })
        .where(eq(eventSources.id, sourceId));
    };

    const pageSchema = z.object({
      connection: z.string(),
      payload: z.object({
        stream: z.string(),
        records: z.array(z.object({ id: z.string(), version: z.string() })),
      }),
    });

    // 1. First scheduled daily relist through brain-sources.ts
    //   (`syncBrainSources` -> `pollDue` -> `readSyncPage`).
    await makeRelistDue();
    await exports.default.syncBrainSources({
      connections: [connectionId],
      syncs: [declaredType],
      dropped: [],
    });
    const firstPages = await exports.default.takeBrainPages();
    const firstTaken = firstPages.filter(
      ({ event: raw }) =>
        pageSchema.parse(JSON.parse(raw)).connection === connectionId
    );
    const firstRecords = firstTaken.flatMap(
      ({ event: raw }) => pageSchema.parse(JSON.parse(raw)).payload.records
    );
    const beforeContent = sent.length;
    const read = await contentOf(
      connectionId,
      firstRecords.map(({ id }) => id)
    );
    const firstEventFetches = sent
      .slice(beforeContent)
      .filter(({ path }) =>
        path.startsWith(`${eventsPath}/${teams.id}`)
      ).length;
    const rewrittenText = textsOf(read.contents)[teams.id] ?? "";
    await exports.default.ackBrainPages({
      done: firstTaken.map(({ id }) => id),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });

    // 2. Second scheduled daily relist with the same unchanged event: emits no changed records and fetches no content.
    await makeRelistDue();
    const beforeSecond = sent.length;
    await exports.default.syncBrainSources({
      connections: [connectionId],
      syncs: [declaredType],
      dropped: [],
    });
    const secondPages = await exports.default.takeBrainPages();
    const secondTaken = secondPages.filter(
      ({ event: raw }) =>
        pageSchema.parse(JSON.parse(raw)).connection === connectionId
    );
    const secondRecords = secondTaken.flatMap(
      ({ event: raw }) => pageSchema.parse(JSON.parse(raw)).payload.records
    );
    const secondEventFetches = sent
      .slice(beforeSecond)
      .filter(({ path }) =>
        path.startsWith(`${eventsPath}/${teams.id}`)
      ).length;
    await exports.default.ackBrainPages({
      done: secondTaken.map(({ id }) => id),
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });

    expect({
      firstRecords,
      firstEventFetches,
      hasFormatHeader: rewrittenText.startsWith("Format: calendar-v2\n"),
      hasVideoCall: rewrittenText.includes(
        "Video call: https://teams.microsoft.com/l/meetup-join/relist"
      ),
      hasLink: rewrittenText.includes(
        "Link: https://outlook.office365.com/owa/?itemid=relist1"
      ),
      hasAttendee: rewrittenText.includes(
        "Attendee: Sales <sales@acme.test> (none)"
      ),
      secondRecords,
      secondEventFetches,
    }).toStrictEqual({
      firstRecords: [{ id: teams.id, version: "v3:review-1" }],
      firstEventFetches: 1,
      hasFormatHeader: true,
      hasVideoCall: true,
      hasLink: true,
      hasAttendee: true,
      secondRecords: [],
      secondEventFetches: 0,
    });
  });
});

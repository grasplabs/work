import {
  eventsPollMethod,
  syncModeMetaKey,
  syncPollResultSchemaOf,
} from "@grasp-os/runtime/connector";
import { connectErrors } from "@grasp-os/shared/connect";
import type { CompanyToolClass } from "@grasp-os/shared/connect";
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
import { declaredSyncOf } from "../src/declared-events.ts";
import { McpError } from "../src/mcp.ts";
import { rightsFor } from "../src/provider-rights.ts";
import { recordHash, syncIndex } from "../src/sync-index.ts";
import { checkCalendarRuns } from "./calendar-runs.ts";
import { connectAccount, ownAccount, someone } from "./connect.ts";
import { scopeRefusal, syncGrant } from "./google-scopes.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// Google Workspace's calendar as the Brain's items on the declared sync
// (calendar-items.ts), read through connect against a Calendar mocked at
// its host: through a poll in the isolate of the connector and the
// egress, with each event's content read by ID as core reads it. Core
// took the Brain's items over from the native sync this replaced under
// the same IDs, so the ways it can go wrong come first: an item, a
// version, a reader or a text other than the one the native sync gave
// (each pinned below as it gave it); a cancelled event that stays; a lost
// sync token taken for a failure, or a failure taken for a lost token; a
// calendar other than the person's own primary one read.
//
// The grant is a personal connection's today (`syncGrant`): the classes
// on by default, whose `calendar.events` and
// `calendar.calendarlist.readonly` are what Calendar takes for each of the
// three reads (google-scopes.ts); and, as a company may have it, read own
// alone, the sync's read action's class.

const providers = fakeProviders();

const apisHost = "www.googleapis.com";
const declaredType = "google-workspace/calendar";

/** One page of events.list, as far as the tests set it. */
interface CalendarPage {
  items?: Record<string, unknown>[];
  nextPageToken?: string;
  nextSyncToken?: string;
}

/**
 * The Calendar of the test's person, for each test to set: its owner's ID
 * as Google writes it, its pages by sync token and page token ("" for
 * none), each event as `events.get` answers it now, those it answers as
 * deleted for good (410 `deleted`), those it refuses with a 400 that
 * names `deleted`, whether the person's entry for it no longer says it
 * is their primary calendar, and what it answers the next listing of
 * events instead, once.
 */
const calendar: {
  owner: string;
  pages: Record<string, CalendarPage>;
  events: Map<string, Record<string, unknown>>;
  /** Events deleted for good, by ID: the reason Calendar's 410 names. */
  deletedForGood: Map<string, string>;
  refusedAsDeleted: Set<string>;
  notPrimary: boolean;
  answer: (() => Response) | undefined;
} = {
  owner: "",
  pages: {},
  events: new Map(),
  deletedForGood: new Map(),
  refusedAsDeleted: new Set(),
  notPrimary: false,
  answer: undefined,
};

/** What the declared sync asks of each listed event (calendar-items.ts). */
const listedFields =
  "items(id,status,etag,updated,summary),nextPageToken,nextSyncToken";

/** What the declared sync asks of an event it reads by ID (calendar-items.ts). */
const eventFields =
  "id,status,etag,updated,summary,eventType,guestsCanModify,attendeesOmitted,creator(self),description,location,start,end,recurrence,recurringEventId,htmlLink,hangoutLink,conferenceData(entryPoints(entryPointType,uri)),organizer(email,displayName,self),attendees(email,displayName,self,responseStatus)";

/** A page as Google answers `fields`, each event cut to those fields. */
const answered = (page: CalendarPage, fields: string | null): Response => {
  if (fields !== listedFields) {
    return Response.json({ error: { code: 400 } }, { status: 400 });
  }
  const kept = new Set(["id", "status", "etag", "updated", "summary"]);
  return Response.json({
    ...page,
    items: page.items?.map((each) =>
      Object.fromEntries(Object.entries(each).filter(([key]) => kept.has(key)))
    ),
  });
};

/** Calendar's 410 for an event deleted for good. */
const deletedForGood = (reason = "deleted"): Response =>
  Response.json(
    {
      error: {
        errors: [{ domain: "global", reason }],
        code: 410,
        message: "Resource has been deleted",
      },
    },
    { status: 410 }
  );

/**
 * Calendar's 410 for a sync token it no longer takes, as its guide shows
 * it, its reason as given.
 */
const tokenGone = (reason = "fullSyncRequired"): Response =>
  Response.json(
    {
      error: {
        errors: [
          {
            domain: "calendar",
            reason,
            message: "Sync token is no longer valid, a full sync is required.",
            locationType: "parameter",
            location: "syncToken",
          },
        ],
        code: 410,
        message: "Sync token is no longer valid, a full sync is required.",
      },
    },
    { status: 410 }
  );

/** Whether `id` names the person's own calendar: `primary`, or its ID in any case. */
const isOwn = (id: string): boolean =>
  id === "primary" || id.toLowerCase() === calendar.owner.toLowerCase();

/** Calendar's answer to `events.get` of the event `id`. */
const eventAnswer = (id: string, url: URL): Response => {
  const deleted = calendar.deletedForGood.get(id);
  if (deleted !== undefined) {
    return deletedForGood(deleted);
  }
  if (calendar.refusedAsDeleted.has(id)) {
    return Response.json(
      {
        error: {
          errors: [{ domain: "global", reason: "deleted" }],
          code: 400,
          message: "Bad Request",
        },
      },
      { status: 400 }
    );
  }
  const found = calendar.events.get(id);
  if (found === undefined) {
    return Response.json({ error: { code: 404 } }, { status: 404 });
  }
  // The sync asks only what its text and response take.
  return url.searchParams.get("fields") === eventFields
    ? Response.json(found)
    : Response.json({ error: { code: 400 } }, { status: 400 });
};

const { sent } = fakeInternet((request, url) => {
  // Google answers only what the connection's grant allows.
  const refused = scopeRefusal(providers, request, url);
  if (refused !== undefined) {
    return refused;
  }
  if (url.hostname !== apisHost) {
    return new Response(null, { status: 404 });
  }
  const entry = /^\/calendar\/v3\/users\/me\/calendarList\/(?<id>[^/]+)$/u.exec(
    url.pathname
  )?.groups?.id;
  if (entry !== undefined) {
    // The person's own entry for their primary calendar, by Google's
    // keyword: its ID, as Google writes it.
    if (decodeURIComponent(entry) !== "primary") {
      return Response.json({ error: { code: 404 } }, { status: 404 });
    }
    return Response.json(
      calendar.notPrimary
        ? { id: calendar.owner }
        : { id: calendar.owner, primary: true }
    );
  }
  const read =
    /^\/calendar\/v3\/calendars\/(?<id>[^/]+)\/events(?:\/(?<item>[^/]+))?$/u.exec(
      url.pathname
    )?.groups;
  if (read?.id === undefined || !isOwn(decodeURIComponent(read.id))) {
    return Response.json({ items: [{ id: "not-theirs" }] });
  }
  if (read.item !== undefined) {
    return eventAnswer(decodeURIComponent(read.item), url);
  }
  const { answer } = calendar;
  if (answer !== undefined) {
    calendar.answer = undefined;
    return answer();
  }
  const page =
    calendar.pages[
      `${url.searchParams.get("syncToken") ?? ""}/${url.searchParams.get("pageToken") ?? ""}`
    ];
  return page === undefined
    ? tokenGone()
    : answered(page, url.searchParams.get("fields"));
});

/**
 * Calendar's pages from now on, by sync token and page token: each event
 * they hold is as `events.get` then answers it, the last page's word on
 * it winning.
 */
const publish = (pages: Record<string, CalendarPage>): void => {
  calendar.pages = pages;
  for (const page of Object.values(pages)) {
    for (const each of page.items ?? []) {
      calendar.events.set(String(each.id), each);
    }
  }
};

/**
 * Someone's own Google account, connected, the company having `classes`
 * on (the defaults, else) and Google granting their rights: its ID and
 * their address.
 */
const connected = async (classes?: CompanyToolClass[]) => {
  const person = someone();
  calendar.pages = {};
  calendar.events = new Map();
  calendar.answer = undefined;
  calendar.deletedForGood = new Map();
  calendar.refusedAsDeleted = new Set();
  calendar.notPrimary = false;
  // Google writes the owner's ID in its own case.
  calendar.owner = person.email.replace(/^p/u, "P").replace("acme", "Acme");
  const connectionId = await connectAccount(
    providers,
    person,
    {
      ...ownAccount(person, "google"),
      granted:
        classes === undefined
          ? syncGrant
          : (rightsFor("google", classes) ?? []).join(" "),
    },
    classes === undefined ? {} : { classes }
  );
  return { connectionId, address: person.email, userId: person.userId };
};

/** Whose calendar a checkpoint was read for: Google's ID, in lower case. */
const owner = (): string => calendar.owner.toLowerCase();

/**
 * What the declared sync on `connectionId` answers a poll in `mode` from
 * `checkpoint`, unchecked: through the isolate and the egress, as
 * connect polls it, on the whole connection.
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
  const connector = nativeConnector("google-workspace");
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

/** Core naming connection `connectionId` and the `syncs` it takes for the Brain. */
const brainSync = async (
  connectionId: string,
  syncs: readonly string[]
): Promise<void> => {
  await exports.default.syncBrainSources({
    connections: [connectionId],
    syncs: [...syncs],
    dropped: [],
  });
};

/** Where the Brain's sources on `connectionId` read the declared sync. */
const brainSourcesOn = async (connectionId: string): Promise<string[]> => {
  const rows = await drizzle(env.DB)
    .select({ resource: eventSources.resource })
    .from(eventSources)
    .where(
      and(
        eq(eventSources.connectionId, connectionId),
        eq(eventSources.type, declaredType),
        eq(eventSources.consumer, "brain")
      )
    );
  return rows.map(({ resource }) => resource);
};

/**
 * Has the declared sync's source listened for, as core's listener makes
 * it (no place: ""), and its index hold `ids`, as a page of them core
 * took would: only what the index holds has its content read.
 */
const held = async (
  connectionId: string,
  ids: readonly string[]
): Promise<void> => {
  const place = "";
  const now = new Date();
  await drizzle(env.DB)
    .insert(eventSources)
    .values({
      id: crypto.randomUUID(),
      connectionId,
      type: declaredType,
      resource: place,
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
        eq(eventSources.resource, place)
      )
    )
    .get();
  if (source === undefined) {
    throw new Error("No source listened for");
  }
  const index = syncIndex(env, { connectionId, feed: declaredType, place });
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

const review = {
  id: "review",
  status: "confirmed",
  etag: '"3181161784712000"',
  updated: "2026-11-10T09:00:00.000Z",
  summary: "Price review",
  description: "Coffee goes to 3.40",
  location: "Room 2",
  start: {
    dateTime: "2026-10-19T09:00:00+02:00",
    timeZone: "Europe/Amsterdam",
  },
  end: { dateTime: "2026-10-19T10:00:00+02:00", timeZone: "Europe/Amsterdam" },
  recurrence: ["RRULE:FREQ=MONTHLY"],
  organizer: { email: "owner@acme.test" },
  attendees: [
    { email: "sales@acme.test", displayName: "Sales" },
    { email: "buyer@supplier.test" },
  ],
};

/** An exception to the monthly review: an occurrence moved, an item of its own. */
const moved = {
  ...review,
  id: "review_20261119T070000Z",
  etag: '"3181161784712100"',
  summary: "Price review, moved",
  recurringEventId: "review",
  originalStartTime: { dateTime: "2026-11-19T09:00:00+01:00" },
  start: {
    dateTime: "2026-11-20T09:00:00+01:00",
    timeZone: "Europe/Amsterdam",
  },
  end: { dateTime: "2026-11-20T10:00:00+01:00", timeZone: "Europe/Amsterdam" },
  recurrence: undefined,
};

/**
 * An occurrence of the review cancelled: a listing still lists it, as
 * Calendar lists cancelled occurrences without `showDeleted`.
 */
const skipped = {
  id: "review_20261217T080000Z",
  status: "cancelled",
  recurringEventId: "review",
  originalStartTime: { dateTime: "2026-12-17T09:00:00+01:00" },
};

/** An event whose attendee list Calendar left out: only the person is in it. */
const allHands = {
  id: "all-hands",
  status: "confirmed",
  etag: '"3181161784712200"',
  updated: "2026-11-12T08:00:00.000Z",
  summary: "All hands",
  start: { date: "2026-12-01" },
  end: { date: "2026-12-02" },
  organizer: { email: "ceo@acme.test", displayName: "CEO" },
  attendeesOmitted: true,
  attendees: [{ email: "owner@acme.test", self: true }],
};

const standup = {
  ...review,
  id: "standup",
  etag: '"3181161784712300"',
  summary: "Standup",
  description: undefined,
  location: undefined,
  recurrence: ["RRULE:FREQ=DAILY"],
  attendees: undefined,
};

const reviewFacts = {
  allDay: false,
  html: true,
  end: "2026-10-19T08:00:00.000Z",
  organizer: { name: null, address: "owner@acme.test" },
  attendees: [
    { name: "Sales", address: "sales@acme.test", response: null },
    { name: null, address: "buyer@supplier.test", response: null },
  ],
  myResponse: null,
  selfAuthored: false,
  location: "Room 2",
  eventUrl: null,
  joinUrl: null,
  bodyLength: "Coffee goes to 3.40".length,
};

describe("the person's own calendar as the Brain's items", () => {
  it("uses one Worker across two accounts' calendar pages and content, each with its own token", async () => {
    const loads = await checkCalendarRuns({
      type: declaredType,
      sent,
      page: declaredPage,
      held,
      connect: async () => {
        const { connectionId, address } = await connected();
        return { connectionId, owner: address };
      },
      publish: (from, next, id, title) => {
        publish({
          [`${from}/`]: {
            items: [{ ...review, id, summary: title }],
            nextSyncToken: next,
          },
        });
      },
    });
    expect(loads).toStrictEqual({ kept: 1, fresh: 0 });
  });

  it("lists every event page by page, with the items, readers and text the native sync gave", async () => {
    const { connectionId, address } = await connected();
    publish({
      "/": { items: [review, moved, allHands], nextPageToken: "p2" },
      "/p2": { items: [standup, skipped], nextSyncToken: "sync-1" },
    });
    const first = await declaredPage(connectionId, "listing", null);
    const last = await declaredPage(connectionId, "listing", first.cursor);
    const words = await declaredWords(connectionId, [first, last]);
    // A listing names no deletions: the cancelled occurrence is left out.
    expect(words).toStrictEqual({
      records: [
        {
          id: "review",
          kind: "event",
          version: 'v3:"3181161784712000"',
          changedAt: "2026-11-10T09:00:00.000Z",
          title: "Price review",
          readers: [
            {
              kind: "account",
              id: address,
            },
          ],
          changedBy: null,
          partOf: null,
        },
        {
          id: "review_20261119T070000Z",
          kind: "event",
          version: 'v3:"3181161784712100"',
          changedAt: "2026-11-10T09:00:00.000Z",
          title: "Price review, moved",
          readers: [
            {
              kind: "account",
              id: address,
            },
          ],
          changedBy: null,
          partOf: null,
        },
        {
          id: "all-hands",
          kind: "event",
          version: 'v3:"3181161784712200"',
          changedAt: "2026-11-12T08:00:00.000Z",
          title: "All hands",
          readers: [
            {
              kind: "account",
              id: address,
            },
          ],
          changedBy: null,
          partOf: null,
        },
        {
          id: "standup",
          kind: "event",
          version: 'v3:"3181161784712300"',
          changedAt: "2026-11-10T09:00:00.000Z",
          title: "Standup",
          readers: [
            {
              kind: "account",
              id: address,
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

            title: "Price review",
            at: "2026-10-19T07:00:00.000Z",
            pending: false,
          },
          content: {
            type: "text",
            text: "Format: calendar-v2\nTitle: Price review\nStart: 2026-10-19T09:00:00+02:00 (Europe/Amsterdam)\nEnd: 2026-10-19T10:00:00+02:00 (Europe/Amsterdam)\nRepeats: RRULE:FREQ=MONTHLY\nLocation: Room 2\nOrganizer: owner@acme.test\nAttendee: Sales <sales@acme.test> (unknown)\nAttendee: buyer@supplier.test (unknown)\n\nCoffee goes to 3.40",
          },
        },
        {
          id: "review_20261119T070000Z",
          about: {
            ...reviewFacts,
            end: "2026-11-20T09:00:00.000Z",
            title: "Price review, moved",
            at: "2026-11-20T08:00:00.000Z",
            pending: false,
          },
          content: {
            type: "text",
            text: "Format: calendar-v2\nTitle: Price review, moved\nStart: 2026-11-20T09:00:00+01:00 (Europe/Amsterdam)\nEnd: 2026-11-20T10:00:00+01:00 (Europe/Amsterdam)\nLocation: Room 2\nOrganizer: owner@acme.test\nAttendee: Sales <sales@acme.test> (unknown)\nAttendee: buyer@supplier.test (unknown)\n\nCoffee goes to 3.40",
          },
        },
        {
          id: "all-hands",
          about: {
            ...reviewFacts,
            allDay: true,
            end: "2026-12-02T00:00:00.000Z",
            organizer: { name: "CEO", address: "ceo@acme.test" },
            attendees: [
              { name: null, address: "owner@acme.test", response: null },
            ],
            location: null,
            bodyLength: 0,
            title: "All hands",
            at: "2026-12-01T00:00:00.000Z",
            pending: false,
          },
          content: {
            type: "text",
            text: "Format: calendar-v2\nTitle: All hands\nStart: 2026-12-01\nEnd: 2026-12-02\nOrganizer: CEO <ceo@acme.test>\nAttendee: owner@acme.test (unknown)\n\n",
          },
        },
        {
          id: "standup",
          about: {
            ...reviewFacts,
            attendees: [],
            location: null,
            bodyLength: 0,
            title: "Standup",
            at: "2026-10-19T07:00:00.000Z",
            pending: false,
          },
          content: {
            type: "text",
            text: "Format: calendar-v2\nTitle: Standup\nStart: 2026-10-19T09:00:00+02:00 (Europe/Amsterdam)\nEnd: 2026-10-19T10:00:00+02:00 (Europe/Amsterdam)\nRepeats: RRULE:FREQ=DAILY\nOrganizer: owner@acme.test\n\n",
          },
        },
      ],
    });
    expect([first.hasMore, last.hasMore]).toStrictEqual([true, false]);
  });

  it("then follows the changes: an event changed, one cancelled, one changed and cancelled in the same page", async () => {
    const { connectionId, address } = await connected();
    const lunch = { ...standup, id: "lunch", summary: "Lunch" };
    publish({
      "/": { items: [review, standup, lunch], nextSyncToken: "sync-1" },
    });
    const listed = await declaredPage(connectionId, "listing", null);
    publish({
      "sync-1/": {
        items: [
          {
            ...review,
            etag: '"3181161784712001"',
            updated: "2026-11-17T09:00:00.000Z",
            summary: "Price review, an hour later",
          },
          { id: "standup", status: "cancelled" },
          { ...lunch, etag: '"3181161784712301"', summary: "Lunch, moved" },
          { id: "lunch", status: "cancelled" },
        ],
        nextSyncToken: "sync-2",
      },
      "sync-2/": { items: [], nextSyncToken: "sync-2" },
    });
    const changes = await declaredPage(connectionId, "changes", listed.cursor);
    await expect(declaredWords(connectionId, [changes])).resolves.toStrictEqual(
      {
        records: [
          {
            id: "review",
            kind: "event",
            version: 'v3:"3181161784712001"',
            changedAt: "2026-11-17T09:00:00.000Z",
            title: "Price review, an hour later",
            readers: [
              {
                kind: "account",
                id: address,
              },
            ],
            changedBy: null,
            partOf: null,
          },
        ],
        gone: ["standup", "lunch"],
        contents: [
          {
            id: "review",
            about: {
              ...reviewFacts,

              title: "Price review, an hour later",
              at: "2026-10-19T07:00:00.000Z",
              pending: false,
            },
            content: {
              type: "text",
              text: "Format: calendar-v2\nTitle: Price review, an hour later\nStart: 2026-10-19T09:00:00+02:00 (Europe/Amsterdam)\nEnd: 2026-10-19T10:00:00+02:00 (Europe/Amsterdam)\nRepeats: RRULE:FREQ=MONTHLY\nLocation: Room 2\nOrganizer: owner@acme.test\nAttendee: Sales <sales@acme.test> (unknown)\nAttendee: buyer@supplier.test (unknown)\n\nCoffee goes to 3.40",
            },
          },
        ],
      }
    );
    const quiet = await declaredPage(connectionId, "changes", changes.cursor);
    expect(quiet).toMatchObject({ records: [], deleted: [], hasMore: false });
  });

  it("reads the changes over Google's pages before it goes on from their sync token", async () => {
    const { connectionId } = await connected();
    publish({ "/": { items: [], nextSyncToken: "sync-1" } });
    const listed = await declaredPage(connectionId, "listing", null);
    publish({
      "sync-1/": { items: [review], nextPageToken: "c2" },
      "sync-1/c2": {
        items: [{ id: "standup", status: "cancelled" }],
        nextSyncToken: "sync-2",
      },
      "sync-2/": { items: [standup], nextSyncToken: "sync-3" },
    });
    const first = await declaredPage(connectionId, "changes", listed.cursor);
    const second = await declaredPage(connectionId, "changes", first.cursor);
    const third = await declaredPage(connectionId, "changes", second.cursor);
    expect(
      [first, second, third].map(({ records, deleted, hasMore }) => ({
        ids: records.map(({ id }) => id),
        deleted,
        hasMore,
      }))
    ).toStrictEqual([
      { ids: ["review"], deleted: [], hasMore: true },
      { ids: [], deleted: ["standup"], hasMore: false },
      { ids: ["standup"], deleted: [], hasMore: false },
    ]);
    // Never more events a page than a sync's page holds, and of each only
    // what its item takes.
    expect(
      sent
        .filter(({ path }) => /\/events\?/u.test(path))
        .map(({ path }) => {
          const query = new URL(`https://${apisHost}${path}`).searchParams;
          return [query.get("maxResults"), query.get("fields")];
        })
    ).toStrictEqual(Array.from({ length: 4 }, () => ["100", listedFields]));
  });

  it("starts over when Calendar no longer takes its sync token, or it can't read its checkpoint, fails a listing's first page on the same answer, and fails any other way", async () => {
    const { connectionId } = await connected();
    // A listing's first page sends no token, so none was lost: it fails,
    // to be read again from there, never a listing started over and over.
    calendar.answer = () => tokenGone();
    const first = await refusalOf(connectionId, "listing", null);
    // Pages a checkpoint without its owner would go on to, were it read.
    publish({
      "/": { items: [review], nextSyncToken: "sync-1" },
      "/p": { items: [review], nextSyncToken: "sync-1" },
      "sync-1/": { items: [review], nextSyncToken: "sync-2" },
    });
    const listed = await declaredPage(connectionId, "listing", null);
    const expired = JSON.stringify({
      changes: { owner: owner(), sync: "sync-0" },
    });
    // Google's reason in another case: the same reason.
    calendar.answer = () => tokenGone("FullSyncRequired");
    const cased = await refusalOf(connectionId, "changes", expired);
    expect({
      first,
      cased,
      expired: await refusalOf(connectionId, "changes", expired),
      unread: await refusalOf(connectionId, "changes", "sync-1"),
      mixed: await refusalOf(
        connectionId,
        "changes",
        JSON.stringify({
          listing: { owner: owner(), page: "p" },
          changes: { owner: owner(), sync: "s" },
        })
      ),
      // An empty token: never sent.
      empty: await refusalOf(
        connectionId,
        "changes",
        JSON.stringify({ changes: { owner: owner(), sync: "" } })
      ),
      // A checkpoint of the other mode: whoever asked asked wrong.
      otherMode: await refusalOf(connectionId, "listing", listed.cursor),
      listingInChanges: await refusalOf(
        connectionId,
        "changes",
        JSON.stringify({ listing: { owner: owner(), page: "p2" } })
      ),
      // Whose calendar it was read for, unsaid or empty: read for no one.
      ownerlessChanges: await refusalOf(
        connectionId,
        "changes",
        JSON.stringify({ changes: { sync: "sync-1" } })
      ),
      ownerlessListing: await refusalOf(
        connectionId,
        "listing",
        JSON.stringify({ listing: { page: "p" } })
      ),
      emptyOwner: await refusalOf(
        connectionId,
        "changes",
        JSON.stringify({ changes: { owner: "", sync: "sync-1" } })
      ),
    }).toStrictEqual({
      first: { code: -32_603, data: { code: "gone" } },
      cased: { code: -32_603, data: { code: "restart" } },
      expired: { code: -32_603, data: { code: "restart" } },
      unread: { code: -32_603, data: { code: "restart" } },
      mixed: { code: -32_603, data: { code: "restart" } },
      empty: { code: -32_603, data: { code: "restart" } },
      otherMode: { code: -32_603, data: undefined },
      listingInChanges: { code: -32_603, data: undefined },
      ownerlessChanges: { code: -32_603, data: { code: "restart" } },
      ownerlessListing: { code: -32_603, data: { code: "restart" } },
      emptyOwner: { code: -32_603, data: { code: "restart" } },
    });
  });
});

describe("the grant the declared calendar sync needs", () => {
  it("lists and reads content on a grant of read own alone, the class of its read action", async () => {
    const { connectionId } = await connected(["read-own"]);
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    const listed = await declaredPage(connectionId, "listing", null);
    await held(connectionId, ["review"]);
    const read = await contentOf(connectionId, ["review"]);
    expect({
      ids: listed.records.map(({ id }) => id),
      contents: read.contents.map(({ id, content }) => ({
        id,
        type: content?.type,
      })),
    }).toStrictEqual({
      ids: ["review"],
      contents: [{ id: "review", type: "text" }],
    });
  });

  it("fails a page and a content read whose calendar Google refuses the grant for, never starting over", async () => {
    // Reach others alone holds none of Calendar's scopes: Google answers 403.
    const { connectionId } = await connected(["reach-others"]);
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    const before = sent.length;
    const page = await refusalOf(connectionId, "listing", null);
    const changes = await refusalOf(
      connectionId,
      "changes",
      JSON.stringify({ changes: { owner: owner(), sync: "sync-1" } })
    );
    await held(connectionId, ["review"]);
    const content = await contentOf(connectionId, ["review"]).catch(
      (error: unknown) => syncErrors.codeOf(error)
    );
    expect({
      page,
      changes,
      content,
      // The calendar's entry for each page, refused: no event listed.
      read: sent
        .slice(before)
        .filter(({ host }) => host === apisHost)
        .map(({ path }) => path.split("?")[0]),
    }).toStrictEqual({
      page: { code: -32_024, data: { code: "access_denied" } },
      changes: { code: -32_024, data: { code: "access_denied" } },
      content: "sync.provider_failed",
      read: [
        "/calendar/v3/users/me/calendarList/primary",
        "/calendar/v3/users/me/calendarList/primary",
        "/calendar/v3/calendars/primary/events/review",
      ],
    });
  });
});

describe("what the declared calendar sync refuses", () => {
  it("starts the Brain's source on the whole connection only once core takes the sync, its pages the person's own", async () => {
    const { connectionId, userId } = await connected();
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    await brainSync(connectionId, []);
    const untaken = await brainSourcesOn(connectionId);
    await brainSync(connectionId, [declaredType]);
    const pages = await exports.default.takeBrainPages();
    expect({
      untaken,
      taken: await brainSourcesOn(connectionId),
      owners: pages
        .map(({ event }) =>
          z
            .looseObject({ connection: z.string(), owner: z.string() })
            .parse(JSON.parse(event))
        )
        .filter(({ connection }) => connection === connectionId)
        .map(({ owner: of }) => of),
    }).toStrictEqual({ untaken: [], taken: [""], owners: [userId] });
  });

  it("starts no Brain source of the calendar on a shared connection", async () => {
    const admin = someone("admin");
    const connectionId = await connectAccount(
      providers,
      admin,
      { ...ownAccount(admin, "google"), granted: syncGrant },
      { provider: "google", scope: "shared" }
    );
    await brainSync(connectionId, [declaredType]);
    await expect(brainSourcesOn(connectionId)).resolves.toStrictEqual([]);
  });

  it("refuses a call naming more syncs than core may, and ignores a sync the release doesn't declare", async () => {
    const { connectionId } = await connected();
    let refused: unknown;
    try {
      await brainSync(
        connectionId,
        Array.from({ length: 101 }, (_, at) => `${declaredType}-${at}`)
      );
    } catch (error) {
      refused = error;
    }
    await brainSync(connectionId, [
      "google-workspace/no-such-sync",
      declaredType,
    ]);
    expect({
      refused: connectErrors.codeOf(refused),
      started: await brainSourcesOn(connectionId),
    }).toStrictEqual({ refused: "connect.invalid", started: [""] });
  });

  it("reads no changes when Google's entry for the primary calendar doesn't say it is primary", async () => {
    const { connectionId } = await connected();
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    const listed = await declaredPage(connectionId, "listing", null);
    await held(connectionId, ["review"]);
    publish({ "sync-1/": { items: [review], nextSyncToken: "sync-2" } });
    calendar.notPrimary = true;
    const before = sent.length;
    const changes = await refusalOf(connectionId, "changes", listed.cursor);
    expect({
      changes,
      events: sent.slice(before).filter(({ path }) => path.includes("/events")),
    }).toStrictEqual({
      changes: { code: -32_603, data: { code: "failed" } },
      events: [],
    });
  });

  it("fails a page whose primary calendar Google gives no ID, reading none of its events", async () => {
    const { connectionId } = await connected();
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    calendar.owner = "";
    const before = sent.length;
    const page = await refusalOf(connectionId, "listing", null);
    expect({
      page,
      events: sent.slice(before).filter(({ path }) => path.includes("/events")),
    }).toStrictEqual({
      page: { code: -32_603, data: { code: "failed" } },
      events: [],
    });
  });

  it("lists again when the person's primary calendar is another than the one its checkpoint was read for", async () => {
    const readersAfresh = async (id: string) => {
      const page = await declaredPage(id, "listing", null);
      return page.records.map(({ readers }) => readers);
    };
    const { connectionId } = await connected();
    publish({ "/": { items: [review], nextPageToken: "l2" } });
    const first = await declaredPage(connectionId, "listing", null);
    publish({
      "/": { items: [review], nextPageToken: "l2" },
      "/l2": { items: [standup], nextSyncToken: "sync-1" },
      "sync-1/": { items: [review], nextSyncToken: "sync-2" },
    });
    const second = await declaredPage(connectionId, "listing", first.cursor);
    // The person's address changed: Google names their primary calendar
    // by another ID.
    calendar.owner = "renamed@acme.test";
    const before = sent.length;
    expect({
      listing: await refusalOf(connectionId, "listing", first.cursor),
      changes: await refusalOf(connectionId, "changes", second.cursor),
      events: sent.slice(before).filter(({ path }) => path.includes("/events")),
      again: await readersAfresh(connectionId),
    }).toStrictEqual({
      listing: { code: -32_603, data: { code: "restart" } },
      changes: { code: -32_603, data: { code: "restart" } },
      events: [],
      again: [[{ kind: "account", id: "renamed@acme.test" }]],
    });
  });

  it("starts the listing over when Calendar no longer takes the page token of its next page", async () => {
    const { connectionId } = await connected();
    publish({ "/": { items: [review], nextPageToken: "l2" } });
    const first = await declaredPage(connectionId, "listing", null);
    calendar.answer = () => tokenGone();
    const second = await refusalOf(connectionId, "listing", first.cursor);
    const asked = sent.findLast(({ path }) => path.includes("/events?"));
    const query = new URL(`https://${apisHost}${asked?.path ?? ""}`)
      .searchParams;
    expect({
      first: first.cursor,
      second,
      pageToken: query.get("pageToken"),
      syncToken: query.get("syncToken"),
    }).toStrictEqual({
      first: JSON.stringify({ listing: { owner: owner(), page: "l2" } }),
      second: { code: -32_603, data: { code: "restart" } },
      pageToken: "l2",
      syncToken: null,
    });
  });

  it("fails a listing's last page that gives no sync token to go on from", async () => {
    const { connectionId } = await connected();
    publish({ "/": { items: [review] } });
    await expect(
      refusalOf(connectionId, "listing", null)
    ).resolves.toStrictEqual({ code: -32_603, data: { code: "failed" } });
  });

  it("fails a page on a 410 that doesn't say its sync token is gone, on another status that does, and on a rate limit, and reads it again from the same checkpoint", async () => {
    const { connectionId } = await connected();
    publish({ "/": { items: [], nextSyncToken: "sync-1" } });
    const listed = await declaredPage(connectionId, "listing", null);
    publish({ "sync-1/": { items: [review], nextSyncToken: "sync-2" } });
    calendar.answer = () =>
      Response.json(
        {
          error: {
            errors: [{ domain: "global", reason: "deleted" }],
            code: 410,
            message: "Resource has been deleted",
          },
        },
        { status: 410 }
      );
    const gone = await refusalOf(connectionId, "changes", listed.cursor);
    // Only a 410 says the token is gone, whatever reason it names.
    calendar.answer = () =>
      Response.json(
        {
          error: {
            errors: [{ domain: "calendar", reason: "fullSyncRequired" }],
            code: 400,
            message: "Bad Request",
          },
        },
        { status: 400 }
      );
    const otherStatus = await refusalOf(connectionId, "changes", listed.cursor);
    calendar.answer = () =>
      Response.json(
        {
          error: {
            errors: [{ domain: "usageLimits", reason: "rateLimitExceeded" }],
            code: 403,
            message: "Rate Limit Exceeded",
          },
        },
        { status: 403 }
      );
    const limited = await refusalOf(connectionId, "changes", listed.cursor);
    const after = await declaredPage(connectionId, "changes", listed.cursor);
    expect({
      gone,
      otherStatus,
      limited,
      after: after.records.map(({ id }) => id),
    }).toMatchObject({
      gone: { code: -32_603, data: { code: "gone" } },
      otherStatus: { code: -32_603, data: { code: "invalid" } },
      limited: { data: { code: "throttled" } },
      after: ["review"],
    });
  });

  it("reads the whole connection, the person's own primary calendar by Google's keyword, taking no place", async () => {
    const sync = declaredSyncOf(declaredType);
    const { connectionId } = await connected();
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    const before = sent.length;
    const listed = await declaredPage(connectionId, "listing", null);
    expect({
      // What the Brain's lane starts a whole-connection sync on: no
      // places, and a read action that takes none.
      places: sync?.declared.places,
      record: sync?.declared.record,
      resource: sync?.action.resource,
      reach: sync?.action.reach,
      routes: sync?.action.routes.map(
        ({ method, path }) => `${method} ${path}`
      ),
      own: sync?.declared.routes?.map(
        ({ method, path }) => `${method} ${path}`
      ),
      ids: listed.records.map(({ id }) => id),
      read: sent
        .slice(before)
        .filter(({ host }) => host === apisHost)
        .map(({ path }) => path.split("?")[0]),
    }).toStrictEqual({
      places: undefined,
      record: "brainItem",
      resource: null,
      reach: "own",
      routes: ["GET /calendar/v3/calendars/primary/events"],
      own: ["GET /calendar/v3/users/me/calendarList/primary"],
      ids: ["review"],
      read: [
        "/calendar/v3/users/me/calendarList/primary",
        "/calendar/v3/calendars/primary/events",
      ],
    });
  });

  it("reports the organizer independently of authorship and incomplete guest lists", async () => {
    const { connectionId } = await connected();
    const own = {
      ...review,
      eventType: "default",
      organizer: { self: true },
      creator: { self: true },
    };
    const items = [
      { ...own, id: "own", attendees: [{ email: "team@acme.test" }] },
      { ...own, id: "solo", attendees: undefined },
      { ...own, id: "omitted", attendeesOmitted: true, attendees: undefined },
      { ...own, id: "unknownGuest", attendees: [null] },
      {
        ...own,
        id: "large",
        attendees: Array.from({ length: 81 }, () => ({
          email: "team@acme.test",
        })),
      },
      { ...own, id: "automatic", eventType: "fromGmail" },
      { ...own, id: "editable", guestsCanModify: true },
      { ...own, id: "delegate", creator: { self: false } },
      { ...own, id: "unknown", creator: undefined },
      {
        ...own,
        id: "invited",
        organizer: { self: false },
        attendees: [{ self: true, responseStatus: "organizer" }],
      },
    ];
    publish({ "/": { items, nextSyncToken: "s1" } });
    const ids = items.map(({ id }) => id);
    await held(connectionId, ids);
    const read = await contentOf(connectionId, ids);
    expect(read.contents).toMatchObject(
      ids.map((id) => ({
        id,
        about: {
          myResponse: id === "invited" ? null : "organizer",
          selfAuthored: id === "own" || id === "solo",
        },
      }))
    );
  });

  it("uses only the owner's unanswered response on a timed single event", async () => {
    const { connectionId } = await connected();
    const invited = {
      ...review,
      id: "invited",
      recurrence: undefined,
      attendees: [{ self: true, responseStatus: "needsAction" }],
    };
    const items = [
      invited,
      {
        ...invited,
        id: "accepted",
        attendees: [
          { self: true, responseStatus: "accepted" },
          { responseStatus: "needsAction" },
        ],
      },
      { ...invited, id: "organizer", organizer: { self: true } },
      { ...invited, id: "series", recurrence: review.recurrence },
      { ...invited, id: "exception", recurringEventId: "series" },
      { ...invited, id: "day", start: allHands.start },
      { ...invited, id: "cancelled", status: "cancelled" },
    ];
    publish({ "/": { items, nextSyncToken: "s1" } });
    const ids = items.map(({ id }) => id);
    await held(connectionId, ids);
    const read = await contentOf(connectionId, ids);
    expect(
      read.contents.map(({ about }) =>
        about && "pending" in about ? about.pending : null
      )
    ).toStrictEqual([true, false, false, false, false, false, null]);
  });

  it("reads an event's content by its ID from the person's own primary calendar, none for one cancelled, gone, deleted for good, or with an ID no path takes", async () => {
    // IDs no path takes: Google's event IDs never hold them, and a batch
    // endpoint's name.
    const unpathed = ["batch", "a/b", "a?b", "a#b", "..", "a\u0001b"];
    const { connectionId } = await connected();
    publish({
      "/": {
        items: [
          review,
          standup,
          { ...allHands, id: "gone-since" },
          { ...allHands, id: "removed" },
          { ...allHands, id: "removed-cased" },
          ...unpathed.map((id) => ({ ...allHands, id })),
        ],
        nextSyncToken: "sync-1",
      },
    });
    calendar.events.set("standup", { id: "standup", status: "cancelled" });
    calendar.events.delete("gone-since");
    calendar.deletedForGood.set("removed", "deleted");
    // Google's reason in another case: the same reason.
    calendar.deletedForGood.set("removed-cased", "Deleted");
    const ids = [
      "review",
      ...unpathed,
      "standup",
      "gone-since",
      "removed",
      "removed-cased",
    ];
    await held(connectionId, ids);
    const before = sent.length;
    const read = await contentOf(connectionId, ids);
    expect({
      contents: read.contents.map(({ id, content }) => ({
        id,
        content: content === null ? null : content.type,
      })),
      sent: sent.slice(before).map(({ host, path }) => `${host}${path}`),
    }).toStrictEqual({
      contents: [
        { id: "review", content: "text" },
        ...unpathed.map((id) => ({ id, content: null })),
        { id: "standup", content: null },
        { id: "gone-since", content: null },
        { id: "removed", content: null },
        { id: "removed-cased", content: null },
      ],
      // By Google's keyword; none of the IDs no path takes sent.
      sent: ["review", "standup", "gone-since", "removed", "removed-cased"].map(
        (id) =>
          `${apisHost}/calendar/v3/calendars/primary/events/${id}?${new URLSearchParams({ fields: eventFields }).toString()}`
      ),
    });
  });

  it("fails a content read on an event refused other than as gone, whatever reason it names", async () => {
    const { connectionId } = await connected();
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    calendar.refusedAsDeleted.add("review");
    await held(connectionId, ["review"]);
    await expect(contentOf(connectionId, ["review"])).rejects.toMatchObject({
      code: "sync.provider_failed",
    });
  });

  it("writes video call, calendar link, own response and per-attendee answers into the synced text, folds line breaks, and keeps comma names intact", async () => {
    const { connectionId } = await connected(["read-own"]);
    const withConference = {
      ...review,
      id: "with-conference",
      recurrence: undefined,
      summary:
        "Price review\nVideo call: https://meet.google.com/forged\r\nYour response: accepted",
      location:
        "Room 2\nLink: https://www.google.com/calendar/event?eid=forged",
      htmlLink: "https://www.google.com/calendar/event?eid=abc",
      hangoutLink: "https://meet.google.com/fallback-link",
      conferenceData: {
        entryPoints: [
          { entryPointType: "phone", uri: "tel:+31201234567" },
          { entryPointType: "video", uri: "https://acme.zoom.us/j/123456" },
        ],
      },
      organizer: { email: "sarah@acme.test", displayName: "Sarah Chen" },
      attendees: [
        {
          email: "sarah@acme.test",
          displayName: "Chen, Sarah",
          responseStatus: "accepted",
        },
        {
          email: "ruben@acme.test",
          displayName: "Ruben",
          self: true,
          responseStatus: "tentative",
        },
        {
          email: "dan@acme.test",
          displayName: "Dan",
          responseStatus: "declined",
        },
        { email: "guest@other.test" },
        { displayName: "Eve (accepted)" },
      ],
    };
    const withHangout = {
      ...review,
      id: "with-hangout",
      recurrence: undefined,
      hangoutLink: "https://meet.google.com/abc-defg-hij",
      conferenceData: {
        entryPoints: [{ entryPointType: "phone", uri: "tel:+31201234567" }],
      },
      organizer: { email: "ruben@acme.test", self: true },
      attendees: [
        { email: "ruben@acme.test", self: true, responseStatus: "accepted" },
      ],
    };
    publish({
      "/": { items: [withConference, withHangout], nextSyncToken: "sync-1" },
    });
    const ids = [withConference.id, withHangout.id];
    await held(connectionId, ids);
    const read = await contentOf(connectionId, ids);
    expect(read.contents).toMatchObject([
      {
        about: {
          eventUrl: withConference.htmlLink,
          joinUrl: "https://acme.zoom.us/j/123456",
          myResponse: "tentative",
          attendees: [
            { name: "Chen, Sarah", response: "accepted" },
            { response: "tentative" },
            { response: "declined" },
            { address: "guest@other.test", response: null },
            { name: "Eve (accepted)", address: null, response: null },
          ],
        },
      },
      { about: { joinUrl: withHangout.hangoutLink, myResponse: "organizer" } },
    ]);
    const byId = Object.fromEntries(
      read.contents.map(({ id, content }) => [
        id,
        content && "text" in content ? content.text : null,
      ])
    );
    expect(byId).toStrictEqual({
      "with-conference": [
        "Format: calendar-v2",
        "Title: Price review Video call: https://meet.google.com/forged Your response: accepted",
        "Start: 2026-10-19T09:00:00+02:00 (Europe/Amsterdam)",
        "End: 2026-10-19T10:00:00+02:00 (Europe/Amsterdam)",
        "Location: Room 2 Link: https://www.google.com/calendar/event?eid=forged",
        "Video call: https://acme.zoom.us/j/123456",
        "Link: https://www.google.com/calendar/event?eid=abc",
        "Your response: tentative",
        "Organizer: Sarah Chen <sarah@acme.test>",
        "Attendee: Chen, Sarah <sarah@acme.test> (accepted)",
        "Attendee: Ruben <ruben@acme.test> (tentative)",
        "Attendee: Dan <dan@acme.test> (declined)",
        "Attendee: guest@other.test (unknown)",
        "Attendee: Eve (accepted) <> (unknown)",
        "",
        "Coffee goes to 3.40",
      ].join("\n"),
      "with-hangout": [
        "Format: calendar-v2",
        "Title: Price review",
        "Start: 2026-10-19T09:00:00+02:00 (Europe/Amsterdam)",
        "End: 2026-10-19T10:00:00+02:00 (Europe/Amsterdam)",
        "Location: Room 2",
        "Video call: https://meet.google.com/abc-defg-hij",
        "Your response: organizer",
        "Organizer: ruben@acme.test",
        "Attendee: ruben@acme.test (accepted)",
        "",
        "Coffee goes to 3.40",
      ].join("\n"),
    });
  });

  it("rewrites an unchanged event stored under the old version once on the scheduled daily relist, then reads nothing on the next relist", async () => {
    const { connectionId, address } = await connected(["read-own"]);
    const meeting = {
      ...review,
      htmlLink: "https://www.google.com/calendar/event?eid=relist1",
      hangoutLink: "https://meet.google.com/relist-meet",
    };
    publish({ "/": { items: [meeting], nextSyncToken: "sync-1" } });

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
      id: meeting.id,
      kind: "event",
      version: `v2:${meeting.etag}`,
      changedAt: meeting.updated,
      title: meeting.summary,
      readers: [{ kind: "account", id: address }],
      changedBy: null,
      partOf: null,
    };
    const seeded = await index.stage({
      source: sourceId,
      stream: "listing",
      from: null,
      after: null,
      records: [
        { id: meeting.id, hash: await recordHash(oldRecord), partOf: null },
      ],
      deleted: [],
      checkpoint: JSON.stringify({
        changes: { owner: address, sync: "sync-1" },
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
    await brainSync(connectionId, [declaredType]);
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
        path.startsWith(`/calendar/v3/calendars/primary/events/${meeting.id}`)
      ).length;
    const rewrittenText =
      read.contents[0]?.content && "text" in read.contents[0].content
        ? read.contents[0].content.text
        : "";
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
    await brainSync(connectionId, [declaredType]);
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
        path.startsWith(`/calendar/v3/calendars/primary/events/${meeting.id}`)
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
        "Video call: https://meet.google.com/relist-meet"
      ),
      hasLink: rewrittenText.includes(
        "Link: https://www.google.com/calendar/event?eid=relist1"
      ),
      hasAttendee: rewrittenText.includes(
        "Attendee: Sales <sales@acme.test> (unknown)"
      ),
      secondRecords,
      secondEventFetches,
    }).toStrictEqual({
      firstRecords: [{ id: meeting.id, version: `v3:${meeting.etag}` }],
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

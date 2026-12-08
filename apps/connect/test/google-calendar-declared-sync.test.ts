import {
  eventsPollMethod,
  syncModeMetaKey,
  syncPollResultSchemaOf,
} from "@grasp-os/runtime/connector";
import { connectErrors } from "@grasp-os/shared/connect";
import { syncErrors } from "@grasp-os/shared/sync";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { nativeConnector } from "../src/bundled-connectors.ts";
import { eventServer } from "../src/connectors.ts";
import { connections, eventSources } from "../src/db/schema.ts";
import { McpError } from "../src/mcp.ts";
import { rightsFor } from "../src/provider-rights.ts";
import { recordHash, syncIndex } from "../src/sync-index.ts";
import { connectAccount, ownAccount, someone } from "./connect.ts";
import { scopeRefusal, syncGrant } from "./google-scopes.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// Google Workspace's calendar as the Brain's items on the declared sync
// (calendar-items.ts), read through connect against a Calendar mocked at
// its host: through a poll in a fresh isolate of the connector and the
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
// and read company alone, the sync's read action's class.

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
  "id,status,etag,updated,summary,description,location,start,end,recurrence,organizer(email,displayName),attendees(email,displayName)";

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

/** A calendar shared with the person by a colleague: not their own. */
const colleague = "colleague@acme.test";

/** A calendar whose entry Google answers as primary, under another ID. */
const elsewhere = "elsewhere@acme.test";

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
  // The sync asks only what its text takes.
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
    const id = decodeURIComponent(entry);
    if (isOwn(id)) {
      return Response.json(
        calendar.notPrimary
          ? { id: calendar.owner }
          : { id: calendar.owner, primary: true }
      );
    }
    if (id === elsewhere) {
      return Response.json({ id: "someone-else@acme.test", primary: true });
    }
    return id === colleague
      ? Response.json({ id: colleague })
      : Response.json({ error: { code: 404 } }, { status: 404 });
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
const connected = async (classes?: ("read-own" | "read-company")[]) => {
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
  return { connectionId, address: person.email };
};

/**
 * What the declared sync on `connectionId` answers a poll in `mode` from
 * `checkpoint`, unchecked: through a fresh isolate and the egress, as
 * connect polls it, held to the calendar `place`.
 */
const poll = async (
  connectionId: string,
  place: string,
  mode: "listing" | "changes",
  checkpoint: string | null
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
    env,
    connection,
    connector,
    { action, declared },
    place,
    2 * 1024 * 1024,
    10_000
  );
  return await server.send(eventsPollMethod, {
    name: "calendar",
    arguments: { calendarId: place },
    cursor: checkpoint,
    _meta: { [syncModeMetaKey]: mode },
  });
};

/** One page of the declared sync, as connect takes it. */
const declaredPage = async (
  connectionId: string,
  place: string,
  mode: "listing" | "changes",
  checkpoint: string | null
) =>
  syncPollResultSchemaOf({ mode, cursor: checkpoint }).parse(
    await poll(connectionId, place, mode, checkpoint)
  );

/** How a poll of the declared sync was refused: its JSON-RPC code and data. */
const refusalOf = async (
  connectionId: string,
  place: string,
  mode: "listing" | "changes",
  checkpoint: string | null
) => {
  try {
    await poll(connectionId, place, mode, checkpoint);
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
 * Has the declared sync's source for `place` listened for, as core's
 * listener makes it, and its index hold `ids`, as a page of them core
 * took would: only what the index holds has its content read.
 */
const held = async (
  connectionId: string,
  place: string,
  ids: readonly string[]
): Promise<void> => {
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
const contentOf = async (
  connectionId: string,
  place: string,
  ids: readonly string[]
) =>
  await exports.default.readSyncContent({
    connectionId,
    type: declaredType,
    place,
    ids: [...ids],
  });

/**
 * What the declared sync's pages tell the Brain, as core takes them: their
 * records and deleted IDs, and the content of each record read by ID.
 */
const declaredWords = async (
  connectionId: string,
  address: string,
  pages: readonly {
    records: Record<string, unknown>[];
    deleted: string[];
  }[]
) => {
  const records = pages.flatMap((page) => page.records);
  const ids = records.map(({ id }) => String(id));
  await held(connectionId, address, ids);
  const read = await contentOf(connectionId, address, ids);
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

describe("the person's own calendar as the Brain's items", () => {
  it("lists every event page by page, with the items, readers and text the native sync gave", async () => {
    const { connectionId, address } = await connected();
    publish({
      "/": { items: [review, moved, allHands], nextPageToken: "p2" },
      "/p2": { items: [standup, skipped], nextSyncToken: "sync-1" },
    });
    const first = await declaredPage(connectionId, address, "listing", null);
    const last = await declaredPage(
      connectionId,
      address,
      "listing",
      first.cursor
    );
    const words = await declaredWords(connectionId, address, [first, last]);
    // A listing names no deletions: the cancelled occurrence is left out.
    expect(words).toStrictEqual({
      records: [
        {
          id: "review",
          kind: "event",
          version: '"3181161784712000"',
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
          version: '"3181161784712100"',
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
          version: '"3181161784712200"',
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
          version: '"3181161784712300"',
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
          content: {
            type: "text",
            text: "Title: Price review\nStart: 2026-10-19T09:00:00+02:00 (Europe/Amsterdam)\nEnd: 2026-10-19T10:00:00+02:00 (Europe/Amsterdam)\nRepeats: RRULE:FREQ=MONTHLY\nLocation: Room 2\nOrganizer: owner@acme.test\nAttendees: Sales <sales@acme.test>, buyer@supplier.test\n\nCoffee goes to 3.40",
          },
        },
        {
          id: "review_20261119T070000Z",
          content: {
            type: "text",
            text: "Title: Price review, moved\nStart: 2026-11-20T09:00:00+01:00 (Europe/Amsterdam)\nEnd: 2026-11-20T10:00:00+01:00 (Europe/Amsterdam)\nLocation: Room 2\nOrganizer: owner@acme.test\nAttendees: Sales <sales@acme.test>, buyer@supplier.test\n\nCoffee goes to 3.40",
          },
        },
        {
          id: "all-hands",
          content: {
            type: "text",
            text: "Title: All hands\nStart: 2026-12-01\nEnd: 2026-12-02\nOrganizer: CEO <ceo@acme.test>\nAttendees: owner@acme.test\n\n",
          },
        },
        {
          id: "standup",
          content: {
            type: "text",
            text: "Title: Standup\nStart: 2026-10-19T09:00:00+02:00 (Europe/Amsterdam)\nEnd: 2026-10-19T10:00:00+02:00 (Europe/Amsterdam)\nRepeats: RRULE:FREQ=DAILY\nOrganizer: owner@acme.test\n\n",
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
    const listed = await declaredPage(connectionId, address, "listing", null);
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
    const changes = await declaredPage(
      connectionId,
      address,
      "changes",
      listed.cursor
    );
    await expect(
      declaredWords(connectionId, address, [changes])
    ).resolves.toStrictEqual({
      records: [
        {
          id: "review",
          kind: "event",
          version: '"3181161784712001"',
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
          content: {
            type: "text",
            text: "Title: Price review, an hour later\nStart: 2026-10-19T09:00:00+02:00 (Europe/Amsterdam)\nEnd: 2026-10-19T10:00:00+02:00 (Europe/Amsterdam)\nRepeats: RRULE:FREQ=MONTHLY\nLocation: Room 2\nOrganizer: owner@acme.test\nAttendees: Sales <sales@acme.test>, buyer@supplier.test\n\nCoffee goes to 3.40",
          },
        },
      ],
    });
    const quiet = await declaredPage(
      connectionId,
      address,
      "changes",
      changes.cursor
    );
    expect(quiet).toMatchObject({ records: [], deleted: [], hasMore: false });
  });

  it("reads the changes over Google's pages before it goes on from their sync token", async () => {
    const { connectionId, address } = await connected();
    publish({ "/": { items: [], nextSyncToken: "sync-1" } });
    const listed = await declaredPage(connectionId, address, "listing", null);
    publish({
      "sync-1/": { items: [review], nextPageToken: "c2" },
      "sync-1/c2": {
        items: [{ id: "standup", status: "cancelled" }],
        nextSyncToken: "sync-2",
      },
      "sync-2/": { items: [standup], nextSyncToken: "sync-3" },
    });
    const first = await declaredPage(
      connectionId,
      address,
      "changes",
      listed.cursor
    );
    const second = await declaredPage(
      connectionId,
      address,
      "changes",
      first.cursor
    );
    const third = await declaredPage(
      connectionId,
      address,
      "changes",
      second.cursor
    );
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
    const { connectionId, address } = await connected();
    // A listing's first page sends no token, so none was lost: it fails,
    // to be read again from there, never a listing started over and over.
    calendar.answer = () => tokenGone();
    const first = await refusalOf(connectionId, address, "listing", null);
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    const listed = await declaredPage(connectionId, address, "listing", null);
    const expired = JSON.stringify({ changes: { sync: "sync-0" } });
    // Google's reason in another case: the same reason.
    calendar.answer = () => tokenGone("FullSyncRequired");
    const cased = await refusalOf(connectionId, address, "changes", expired);
    expect({
      first,
      cased,
      expired: await refusalOf(connectionId, address, "changes", expired),
      unread: await refusalOf(connectionId, address, "changes", "sync-1"),
      mixed: await refusalOf(
        connectionId,
        address,
        "changes",
        JSON.stringify({ listing: { page: "p" }, changes: { sync: "s" } })
      ),
      // An empty token: never sent.
      empty: await refusalOf(
        connectionId,
        address,
        "changes",
        JSON.stringify({ changes: { sync: "" } })
      ),
      // A checkpoint of the other mode: whoever asked asked wrong.
      otherMode: await refusalOf(
        connectionId,
        address,
        "listing",
        listed.cursor
      ),
      listingInChanges: await refusalOf(
        connectionId,
        address,
        "changes",
        JSON.stringify({ listing: { page: "p2" } })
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
    });
  });
});

describe("the grant the declared calendar sync needs", () => {
  it("lists and reads content on a grant of read own and read company alone", async () => {
    const { connectionId, address } = await connected([
      "read-own",
      "read-company",
    ]);
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    const listed = await declaredPage(connectionId, address, "listing", null);
    await held(connectionId, address, ["review"]);
    const read = await contentOf(connectionId, address, ["review"]);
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
    // Read own alone holds none of Calendar's scopes: Google answers 403.
    const { connectionId, address } = await connected(["read-own"]);
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    const before = sent.length;
    const page = await refusalOf(connectionId, address, "listing", null);
    const changes = await refusalOf(
      connectionId,
      address,
      "changes",
      JSON.stringify({ changes: { sync: "sync-1" } })
    );
    await held(connectionId, address, ["review"]);
    const content = await contentOf(connectionId, address, ["review"]).catch(
      (error: unknown) => syncErrors.codeOf(error)
    );
    expect({
      page,
      changes,
      content,
      // The calendar's entry alone, each time: no event asked for.
      read: sent
        .slice(before)
        .filter(({ host }) => host === apisHost)
        .map(({ path }) => path.split("?")[0]),
    }).toStrictEqual({
      page: { code: -32_024, data: { code: "access_denied" } },
      changes: { code: -32_024, data: { code: "access_denied" } },
      content: "sync.provider_failed",
      read: Array.from(
        { length: 3 },
        () =>
          `/calendar/v3/users/me/calendarList/${encodeURIComponent(address)}`
      ),
    });
  });
});

describe("what the declared calendar sync refuses", () => {
  it("starts the Brain's source only where core takes the sync, and only at the account's own address", async () => {
    const { connectionId, address } = await connected();
    await brainSync(connectionId, []);
    const untaken = await brainSourcesOn(connectionId);
    await brainSync(connectionId, [declaredType]);
    expect({
      untaken,
      taken: await brainSourcesOn(connectionId),
    }).toStrictEqual({ untaken: [], taken: [address] });
  });

  it("stops the Brain's source once the address it reads is no longer the connection's own, and starts none at no address", async () => {
    const { connectionId, address } = await connected();
    const other = "other@acme.test";
    const addressed = async (email: string | null) => {
      await drizzle(env.DB)
        .update(connections)
        .set({ accountEmail: email })
        .where(eq(connections.id, connectionId));
      await brainSync(connectionId, [declaredType]);
      return await brainSourcesOn(connectionId);
    };
    await brainSync(connectionId, [declaredType]);
    const own = await brainSourcesOn(connectionId);
    expect({
      own,
      moved: await addressed(other),
      none: await addressed(null),
      empty: await addressed(""),
    }).toStrictEqual({ own: [address], moved: [other], none: [], empty: [] });
  });

  it("starts no Brain source of the calendar on a shared connection, though its account's address is set", async () => {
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
    const { connectionId, address } = await connected();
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
    }).toStrictEqual({ refused: "connect.invalid", started: [address] });
  });

  it("reads nothing of a calendar that stopped being the person's primary one, neither its changes nor an event's content", async () => {
    const { connectionId, address } = await connected();
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    const listed = await declaredPage(connectionId, address, "listing", null);
    await held(connectionId, address, ["review"]);
    publish({ "sync-1/": { items: [review], nextSyncToken: "sync-2" } });
    calendar.notPrimary = true;
    const before = sent.length;
    const changes = await refusalOf(
      connectionId,
      address,
      "changes",
      listed.cursor
    );
    const content = await contentOf(connectionId, address, ["review"]).catch(
      (error: unknown) => syncErrors.codeOf(error)
    );
    expect({
      changes,
      content,
      events: sent.slice(before).filter(({ path }) => path.includes("/events")),
    }).toStrictEqual({
      changes: { code: -32_603, data: { code: "failed" } },
      content: "sync.provider_failed",
      events: [],
    });
  });

  it("starts the listing over when Calendar no longer takes the page token of its next page", async () => {
    const { connectionId, address } = await connected();
    publish({ "/": { items: [review], nextPageToken: "l2" } });
    const first = await declaredPage(connectionId, address, "listing", null);
    calendar.answer = () => tokenGone();
    const second = await refusalOf(
      connectionId,
      address,
      "listing",
      first.cursor
    );
    const asked = sent.findLast(({ path }) => path.includes("/events?"));
    const query = new URL(`https://${apisHost}${asked?.path ?? ""}`)
      .searchParams;
    expect({
      first: first.cursor,
      second,
      pageToken: query.get("pageToken"),
      syncToken: query.get("syncToken"),
    }).toStrictEqual({
      first: JSON.stringify({ listing: { page: "l2" } }),
      second: { code: -32_603, data: { code: "restart" } },
      pageToken: "l2",
      syncToken: null,
    });
  });

  it("fails a listing's last page that gives no sync token to go on from", async () => {
    const { connectionId, address } = await connected();
    publish({ "/": { items: [review] } });
    await expect(
      refusalOf(connectionId, address, "listing", null)
    ).resolves.toStrictEqual({ code: -32_603, data: { code: "failed" } });
  });

  it("fails a page on a 410 that doesn't say its sync token is gone, on another status that does, and on a rate limit, and reads it again from the same checkpoint", async () => {
    const { connectionId, address } = await connected();
    publish({ "/": { items: [], nextSyncToken: "sync-1" } });
    const listed = await declaredPage(connectionId, address, "listing", null);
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
    const gone = await refusalOf(
      connectionId,
      address,
      "changes",
      listed.cursor
    );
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
    const otherStatus = await refusalOf(
      connectionId,
      address,
      "changes",
      listed.cursor
    );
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
    const limited = await refusalOf(
      connectionId,
      address,
      "changes",
      listed.cursor
    );
    const after = await declaredPage(
      connectionId,
      address,
      "changes",
      listed.cursor
    );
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

  it("reads no event of a calendar that isn't the person's own primary one, by its own ID, nor of a place no path takes", async () => {
    const { connectionId } = await connected();
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    const before = sent.length;
    const refusal = { code: -32_603, data: { code: "failed" } };
    const places = [
      "batch",
      "a/b@acme.test",
      "a?b@acme.test",
      "a#b@acme.test",
      "..",
      "",
      "a\u0001b@acme.test",
    ];
    expect({
      // Shared with them: not primary.
      colleague: await refusalOf(connectionId, colleague, "listing", null),
      // Google's alias: primary, but named by no ID of its own.
      alias: await refusalOf(connectionId, "primary", "listing", null),
      // Primary, Google says, of another ID than the place's.
      elsewhere: await refusalOf(connectionId, elsewhere, "listing", null),
      unpathed: await Promise.all(
        places.map(
          async (place) => await refusalOf(connectionId, place, "listing", null)
        )
      ),
      // Only the entries of the three places that are addresses.
      read: sent
        .slice(before)
        .filter(({ host }) => host === apisHost)
        .map(({ path }) => path),
    }).toStrictEqual({
      colleague: refusal,
      alias: { code: -32_603, data: { code: "invalid" } },
      elsewhere: refusal,
      // Refused as the sync's arguments, before its read.
      unpathed: places.map(() => ({ code: -32_602, data: undefined })),
      read: [colleague, elsewhere].map(
        (place) =>
          `/calendar/v3/users/me/calendarList/${encodeURIComponent(place)}?fields=id%2Cprimary`
      ),
    });
  });

  it("reads an event's content by its ID once the place is the person's own primary calendar, none for one cancelled, gone, deleted for good, or with an ID no path takes", async () => {
    // IDs no path takes: Google's event IDs never hold them, and a batch
    // endpoint's name.
    const unpathed = ["batch", "a/b", "a?b", "a#b", "..", "a\u0001b"];
    const { connectionId, address } = await connected();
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
    await held(connectionId, address, ids);
    const before = sent.length;
    const read = await contentOf(connectionId, address, ids);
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
      // The calendar's entry first; none of the IDs no path takes sent.
      sent: [
        `${apisHost}/calendar/v3/users/me/calendarList/${encodeURIComponent(address)}?fields=id%2Cprimary`,
        ...["review", "standup", "gone-since", "removed", "removed-cased"].map(
          (id) =>
            `${apisHost}/calendar/v3/calendars/${encodeURIComponent(address)}/events/${id}?${new URLSearchParams({ fields: eventFields }).toString()}`
        ),
      ],
    });
  });

  it("fails a content read on an event refused other than as gone, whatever reason it names", async () => {
    const { connectionId, address } = await connected();
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    calendar.refusedAsDeleted.add("review");
    await held(connectionId, address, ["review"]);
    await expect(
      contentOf(connectionId, address, ["review"])
    ).rejects.toMatchObject({ code: "sync.provider_failed" });
  });

  it("reads no event's content of a calendar that isn't the person's own primary one", async () => {
    const { connectionId } = await connected();
    publish({ "/": { items: [review], nextSyncToken: "sync-1" } });
    await held(connectionId, colleague, ["review"]);
    // Connect reads the Brain's calendar only at the account's own
    // address (brain-places.ts), so it never asks Google.
    await expect(
      contentOf(connectionId, colleague, ["review"])
    ).rejects.toMatchObject({ code: "sync.not_found" });
    expect(
      sent
        .filter(({ path }) => path.includes("/events"))
        .map(({ path }) => path)
    ).toStrictEqual([]);
  });
});

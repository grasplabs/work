import type { EventListener } from "@grasp-os/shared/connect";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import {
  connectorEventSchema,
  recordsChangedSchema,
} from "@grasp-os/shared/workflows";
import { env, exports } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { outboxRowMaxBytes } from "../src/declared-syncs.ts";
import { pollIntervalMs } from "../src/events.ts";
import { syncIndex } from "../src/sync-index.ts";
import { auditEvents, connectWith, someone } from "./connect.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// Pipedrive's deals (fixtures/pipedrive/deals-sync.ts), a sync, read by
// connect where a listener names it, through its public path as core
// drives it: `syncEventSources` reads a page of each source that is due,
// staged in the source's index (sync-index.ts) and kept in the outbox as
// `records.changed`; `takeConnectorEvents` and `ackConnectorEvents` are
// core taking them. The ways it can go wrong first: a page sent twice or
// lost, a record sent again unchanged, a failed page sending something,
// pages overtaking each other, the vendor's wait, a checkpoint the sync
// can't go on from, and a page too large for one outbox row or one take.

const host = "api.pipedrive.com";
const type = "pipedrive/deals";

interface Deal {
  id: number;
  title: string;
  status: "open" | "won" | "lost" | "deleted";
  is_deleted: boolean;
  pipeline_id: number;
  update_time: string;
}

/** Pipedrive's deals, deleted ones too, as it keeps them for 30 days. */
let deals: Deal[] = [];

/** What Pipedrive answers its next request for deals instead, once. */
let instead: (() => Response) | undefined;

/** The accounts Pipedrive has signed in so far: each key is another's. */
let accounts = 0;

/** When Pipedrive's clock starts, each test. */
const clockStart = Date.parse("2026-12-01T09:00:00Z");

/** Pipedrive's clock, a second at a time, as it writes times. */
let clock = clockStart;

const tick = (): string => {
  clock += 1000;
  return new Date(clock).toISOString().replace(".000Z", "Z");
};

const put = (id: number, changes: Partial<Deal> = {}): void => {
  const deal: Deal = {
    id,
    title: `Deal ${id}`,
    status: "open",
    is_deleted: false,
    pipeline_id: 1,
    ...deals.find((each) => each.id === id),
    ...changes,
    update_time: tick(),
  };
  deals = [...deals.filter((each) => each.id !== id), deal];
};

/** Deals `from` to `to`, each put in turn. */
const putEach = (from: number, to: number, changes: Partial<Deal> = {}) => {
  for (let id = from; id <= to; id += 1) {
    put(id, changes);
  }
};

/**
 * Pipedrive's API v2 list of deals, as far as the sync asks it: by
 * status (all but deleted unless asked), updated since a time
 * (inclusive), sorted, a page at a time behind an opaque cursor.
 */
const dealsPage = (query: URLSearchParams): Response => {
  const statuses = (query.get("status") ?? "open,won,lost").split(",");
  const since = query.get("updated_since");
  const sortBy = query.get("sort_by") === "update_time" ? "update_time" : "id";
  const found = deals
    .filter(
      (deal) =>
        statuses.includes(deal.status) &&
        (since === null || deal.update_time >= since)
    )
    .toSorted((one, other) =>
      sortBy === "id"
        ? one.id - other.id
        : one.update_time.localeCompare(other.update_time) || one.id - other.id
    );
  if (query.get("sort_direction") === "desc") {
    found.reverse();
  }
  const offset = Number(atob(query.get("cursor") ?? btoa("0")));
  const limit = Number(query.get("limit") ?? "100");
  return Response.json({
    success: true,
    data: found.slice(offset, offset + limit),
    additional_data: {
      next_cursor:
        offset + limit < found.length ? btoa(String(offset + limit)) : null,
    },
  });
};

// Registered first: the internet hands sign-in's own requests on to them.
fakeProviders();
const { sent } = fakeInternet((_request, url) => {
  if (url.hostname !== host) {
    return new Response("Taken");
  }
  if (url.pathname === "/api/v1/users/me") {
    return Response.json({
      data: { id: (accounts += 1), name: "Sales", email: "sales@acme.test" },
    });
  }
  if (url.pathname !== "/api/v2/deals") {
    return Response.json({ error: "No such route" }, { status: 404 });
  }
  const answer = instead;
  instead = undefined;
  return answer === undefined ? dealsPage(url.searchParams) : answer();
});
const audit = auditEvents();

/** An admin's shared connection to Pipedrive, and the listener of its trigger on the deals sync. */
const connected = async () => {
  const person = someone("admin");
  const { connectionId } = await exports.default.connectWithKey({
    person,
    provider: "pipedrive",
    scope: "shared",
    key: "a-pipedrive-key",
  });
  const id = connectionIdSchema.parse(connectionId);
  const listener: EventListener = {
    type,
    connection: id,
    resource: null,
    owner: person.userId,
    action: "deals.list",
  };
  return { id, listener };
};

/** Core's clock telling connect who listens, once: one page of each source due. */
const sync = async (
  listeners: EventListener[],
  connect: Pick<typeof exports.default, "syncEventSources"> = exports.default
): Promise<void> => {
  await connect.syncEventSources(listeners);
};

/** A minute (or `ms`) passes. */
const later = (ms = pollIntervalMs): void => {
  vi.setSystemTime(Date.now() + ms);
};

const deliveredSchema = connectorEventSchema
  .omit({ payload: true })
  .extend({ payload: recordsChangedSchema });

/** Core taking one take of the outbox and settling each event as delivered. */
const delivered = async () => {
  const taken = await exports.default.takeConnectorEvents();
  if (taken.length > 0) {
    await exports.default.ackConnectorEvents({
      done: taken.map(({ id }) => id),
      failed: [],
    });
  }
  return taken.map(({ event }) => deliveredSchema.parse(JSON.parse(event)));
};

type Delivered = Awaited<ReturnType<typeof delivered>>;

/** What each event core took carries: its records' IDs and the IDs deleted. */
const told = (events: Delivered) =>
  events.map(({ payload }) => ({
    records: payload.records.map(({ id }) => id),
    deleted: payload.deleted,
  }));

/** The IDs `from` to `to`, as Pipedrive's deals sync names them. */
const ids = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, at) => String(from + at));

const sourceSchema = z.object({
  failures: z.number(),
  poll_at: z.number(),
  lost_at: z.number().nullable(),
  cursor: z.string().nullable(),
});

/** The source of connection `id`, as it stands. */
const theSource = async (id: string) =>
  sourceSchema.parse(
    await env.DB.prepare(
      "SELECT failures, poll_at, lost_at, cursor FROM event_sources WHERE connection_id = ?"
    )
      .bind(id)
      .first()
  );

/** The requests for deals that left connect, as sent. */
const dealRequests = (): string[] =>
  sent
    .filter(({ path }) => path.startsWith("/api/v2/deals"))
    .map(({ path }) => path);

/** The index of connection `id`'s deals sync. */
const indexOf = (id: string) =>
  syncIndex(env, { connectionId: id, feed: type, place: "" });

/**
 * Moves `stream` of connection `id`'s index on to `checkpoint`, through
 * its own stage and commit, as a page read there would: one the sync
 * can't go on from, for a test's sake.
 */
const moveTo = async (
  id: string,
  stream: "listing" | "changes",
  checkpoint: string
): Promise<void> => {
  const index = indexOf(id);
  const at = await index.checkpoint(stream);
  const staged = await index.stage({
    stream,
    from: at.checkpoint,
    after: at.after,
    records: [],
    deleted: [],
    checkpoint,
    hasMore: stream === "listing",
  });
  if (staged.outcome !== "staged") {
    throw new Error(`Not staged: ${staged.outcome}`);
  }
  await index.commit(staged.pageId);
};

/** The audit events of reading a sync and of its failing. */
const audited = async () => {
  const events = await audit.events();
  return events
    .filter(({ action }) =>
      ["connection.events.read", "connection.events.failed"].includes(action)
    )
    .map(({ action, detail }) => [action, detail]);
};

/** A deal as Pipedrive's deals sync writes its record, its `title` as given. */
const dealRecord = (dealId: number, title: string) => ({
  id: String(dealId),
  title,
  status: "open",
  pipeline_id: 1,
  stage_id: null,
  owner_id: null,
  value: null,
  currency: null,
  add_time: null,
  update_time: "2026-12-01T09:00:00Z",
  close_time: null,
  expected_close_date: null,
});

/** Bytes of `events` as JSON, as UTF-8. */
const bytesOf = (events: Delivered): number =>
  events.reduce(
    (sum, event) =>
      sum + new TextEncoder().encode(JSON.stringify(event)).byteLength,
    0
  );

/** `events` by the page each is of: its records, its parts, its sequences. */
const pagesOf = (events: Delivered) =>
  Object.values(Object.groupBy(events, (event) => event.connection)).map(
    (page = []) => ({
      records: page.flatMap(({ payload }) => payload.records).length,
      parts: page
        .map(({ payload }) => `${payload.part}/${payload.parts}`)
        .toSorted(),
      sequences: new Set(page.map(({ payload }) => payload.sequence)).size,
    })
  );

describe("a sync connect reads where a listener names it", () => {
  beforeEach(async () => {
    deals = [];
    instead = undefined;
    clock = clockStart;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-02T09:00:00Z"));
    await env.DB.batch([
      env.DB.prepare("DELETE FROM event_sources"),
      env.DB.prepare("DELETE FROM connector_events"),
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("lists Pipedrive's deals from the start to the end, one records.changed a page, then reads their changes", async () => {
    const { id, listener } = await connected();
    putEach(1, 250);
    const pages = [];
    for (let page = 0; page < 3; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a page a sync, each taken before the next
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      pages.push(await delivered());
    }
    const afterListing = await theSource(id);
    later();
    put(120, { title: "Renewal" });
    put(3, { status: "deleted", is_deleted: true });
    await sync([listener]);
    const changes = await delivered();
    const events = [...pages.flat(), ...changes];

    expect({
      told: [...pages, changes].map(told),
      sequences: events.map(({ payload }) => payload.sequence),
      parts: events.map(({ payload }) => [payload.part, payload.parts]),
      lostAt: afterListing.lost_at,
      audited: await audited(),
    }).toStrictEqual({
      told: [
        [{ records: ids(1, 100), deleted: [] }],
        [{ records: ids(101, 200), deleted: [] }],
        [{ records: ids(201, 250), deleted: [] }],
        // Deal 250, read again from when the listing began, unchanged.
        [{ records: ["120"], deleted: ["3"] }],
      ],
      sequences: [1, 2, 3, 4],
      parts: [
        [1, 1],
        [1, 1],
        [1, 1],
        [1, 1],
      ],
      lostAt: null,
      audited: [
        ["connection.events.read", { type, count: 100, deleted: 0 }],
        ["connection.events.read", { type, count: 100, deleted: 0 }],
        ["connection.events.read", { type, count: 50, deleted: 0 }],
        ["connection.events.read", { type, count: 1, deleted: 1 }],
      ],
    });
    const [first] = events;
    expect(first).toMatchObject({
      connection: id,
      owner: null,
      action: "deals.list",
      type,
    });
    expect(first?.id).toMatch(/^[\da-f-]{36}\.1$/u);
    expect(first).not.toHaveProperty("resource");
    expect(first?.payload.records[0]).toStrictEqual({
      id: "1",
      title: "Deal 1",
      status: "open",
      pipeline_id: 1,
      stage_id: null,
      owner_id: null,
      value: null,
      currency: null,
      add_time: null,
      update_time: "2026-12-01T09:00:01Z",
      close_time: null,
      expected_close_date: null,
    });
  });

  it("sends a record that hasn't changed once only", async () => {
    const { listener } = await connected();
    putEach(1, 3);
    const deliveries = [];
    for (const change of [undefined, undefined, undefined, 2]) {
      if (change !== undefined) {
        put(change, { status: "won" });
      }
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      deliveries.push(told(await delivered()));
      later();
    }
    expect(deliveries).toStrictEqual([
      [{ records: ids(1, 3), deleted: [] }],
      // Deal 3, updated last, read again from when the listing began.
      [],
      // The time read last, read again.
      [],
      [{ records: ["2"], deleted: [] }],
    ]);
  });

  it("sends nothing for a page that failed, and reads it again", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    await sync([listener]);
    const first = told(await delivered());
    instead = () => Response.json({ error: "Broken" }, { status: 500 });
    await sync([listener]);
    const failed = {
      told: told(await delivered()),
      source: await theSource(id),
    };
    later();
    await sync([listener]);
    expect({
      first,
      failed: { told: failed.told, failures: failed.source.failures },
      again: told(await delivered()),
    }).toStrictEqual({
      first: [{ records: ids(1, 100), deleted: [] }],
      failed: { told: [], failures: 1 },
      again: [{ records: ids(101, 150), deleted: [] }],
    });
  });

  it("reads a source's next page only once core took the one before", async () => {
    const { listener } = await connected();
    putEach(1, 250);
    await sync([listener]);
    const read = dealRequests().length;
    await sync([listener]);
    later();
    await sync([listener]);
    const waiting = dealRequests().length - read;
    const firstTake = told(await delivered());
    await sync([listener]);
    expect({
      waiting,
      firstTake,
      next: told(await delivered()),
    }).toStrictEqual({
      waiting: 0,
      firstTake: [{ records: ids(1, 100), deleted: [] }],
      next: [{ records: ids(101, 200), deleted: [] }],
    });
  });

  it("sends a page again, losing nothing, when connect stopped between the outbox and the index", async () => {
    const { listener } = await connected();
    putEach(1, 150);
    let stops = 1;
    // The index, its commit failing once: connect stopped after the outbox.
    const SYNC_INDEX = new Proxy(env.SYNC_INDEX, {
      get: (namespace, property): unknown =>
        property === "getByName"
          ? (name: string) =>
              new Proxy(namespace.getByName(name), {
                get: (stub, method): unknown => {
                  const own: unknown = Reflect.get(stub, method, stub);
                  if (method === "commit" && stops > 0) {
                    return () => {
                      stops -= 1;
                      throw new Error("Connect stopped before the commit");
                    };
                  }
                  return typeof own === "function"
                    ? (...args: unknown[]): unknown =>
                        Reflect.apply(own, stub, args)
                    : own;
                },
              })
          : Reflect.get(namespace, property, namespace),
    });
    await sync([listener], connectWith({ SYNC_INDEX }));
    const stopped = await delivered();
    later();
    await sync([listener]);
    const again = await delivered();
    await sync([listener]);
    const next = await delivered();
    expect({
      told: [stopped, again, next].map(told),
      sequences: [...stopped, ...again, ...next].map(
        ({ payload }) => payload.sequence
      ),
    }).toStrictEqual({
      told: [
        [{ records: ids(1, 100), deleted: [] }],
        [{ records: ids(1, 100), deleted: [] }],
        [{ records: ids(101, 150), deleted: [] }],
      ],
      sequences: [1, 2, 3],
    });
  });

  it("waits as Pipedrive asks while it is unavailable, then reads on", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    instead = () =>
      Response.json(
        { error: "Down for maintenance" },
        { status: 503, headers: { "retry-after": "120" } }
      );
    await sync([listener]);
    const waiting = await theSource(id);
    const before = told(await delivered());
    later(120_000);
    await sync([listener]);
    expect({
      wait: waiting.poll_at - (Date.now() - 120_000),
      failures: waiting.failures,
      before,
      after: told(await delivered()),
    }).toStrictEqual({
      wait: 120_000,
      failures: 1,
      before: [],
      after: [{ records: ids(1, 3), deleted: [] }],
    });
  });

  it("lists from the start again after a checkpoint of changes the sync can't go on from, then reads on from where that listing ends", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    await moveTo(id, "changes", "not a checkpoint");
    later();
    await sync([listener]);
    const restarted = await theSource(id);
    later();
    await sync([listener]);
    const relisted = {
      told: told(await delivered()),
      source: await theSource(id),
    };
    put(2, { status: "won" });
    later();
    await sync([listener]);
    const changes = await indexOf(id).checkpoint("changes");
    expect({
      restarted: [restarted.failures, restarted.lost_at !== null],
      relisted: [relisted.told, relisted.source.lost_at],
      changes: changes.checkpoint,
      after: told(await delivered()),
    }).toStrictEqual({
      restarted: [1, true],
      // Every deal as it was: nothing to tell.
      relisted: [[], null],
      changes: JSON.stringify({ since: "2026-12-01T09:00:04Z" }),
      after: [{ records: ["2"], deleted: [] }],
    });
  });

  it("fails the source when the sync restarts again in a listing begun from a restart", async () => {
    const { id, listener } = await connected();
    putEach(1, 150);
    for (let page = 0; page < 2; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a page a sync
      await sync([listener]);
      // oxlint-disable-next-line no-await-in-loop -- core takes each in turn
      await delivered();
    }
    await moveTo(id, "changes", "not a checkpoint");
    later();
    await sync([listener]);
    later();
    // The listing from the start, its first page: every deal as it was.
    await sync([listener]);
    await moveTo(id, "listing", "not a checkpoint either");
    await sync([listener]);
    const failed = await theSource(id);
    const listing = await indexOf(id).checkpoint("listing");
    const failedEvents = await audited();
    expect({
      wait: failed.poll_at - Date.now(),
      failures: failed.failures,
      listing: listing.checkpoint,
      audited: failedEvents.filter(
        ([action]) => action === "connection.events.failed"
      ),
    }).toStrictEqual({
      wait: 60 * 60_000,
      failures: 10,
      // Abandoned: the next try lists from the start.
      listing: null,
      audited: [["connection.events.failed", { type, failures: 10 }]],
    });
  });

  it("lists from the start again after a page of changes left a record out", async () => {
    const { id, listener } = await connected();
    putEach(1, 3);
    await sync([listener]);
    await delivered();
    put(2, { title: "x".repeat(17_000) });
    later();
    await sync([listener]);
    const leftOut = await theSource(id);
    const listed = dealRequests().length;
    later();
    await sync([listener]);
    expect({
      lostAt: leftOut.lost_at !== null,
      next: dealRequests()
        .slice(listed)
        .some((path) => path.includes("sort_by=id")),
    }).toStrictEqual({ lostAt: true, next: true });
  });

  it("writes a page of 100 records of 16 KiB as parts of one page, each row under its bound, and hands core at most 4 MiB at once", async () => {
    const sources = [await connected(), await connected(), await connected()];
    // Each record exactly 16 KiB as JSON, the most a record may be.
    for (let dealId = 1; dealId <= 100; dealId += 1) {
      const overhead = JSON.stringify(dealRecord(dealId, "")).length;
      put(dealId, { title: "x".repeat(16 * 1024 - overhead) });
    }
    await sync(sources.map(({ listener }) => listener));
    const { results: rows } = await env.DB.prepare(
      "SELECT octet_length(event) AS bytes FROM connector_events ORDER BY rowid"
    ).all<{ bytes: number }>();
    const firstTake = await delivered();
    const secondTake = await delivered();
    expect({
      rows: rows.length,
      underBound: rows.every(({ bytes }) => bytes <= outboxRowMaxBytes),
      // Not all 4.8 MB at once: the rest in the next take.
      taken: firstTake.length + secondTake.length,
      split: secondTake.length > 0,
      firstTakeUnder: bytesOf(firstTake) <= 4 * 1024 * 1024,
      pages: pagesOf([...firstTake, ...secondTake]),
    }).toStrictEqual({
      rows: 6,
      underBound: true,
      taken: 6,
      split: true,
      firstTakeUnder: true,
      pages: Array.from({ length: 3 }, () => ({
        records: 100,
        parts: ["1/2", "2/2"],
        sequences: 1,
      })),
    });
  });

  it("weighs a page waiting in the outbox as a poll's events against its room", async () => {
    const one = await connected();
    const other = await connected();
    putEach(1, 150);
    await sync([one.listener]);
    // The outbox all but full: with the page waiting, too full to read.
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 9800)
      INSERT INTO connector_events (id, key, connection_id, event, attempts, retry_at, created_at)
      SELECT 'filler-' || i, json_array('filler', i), ?, '{}', 0, ?, ? FROM n`
    )
      .bind(one.id, Date.now() + 60 * 60_000, Date.now())
      .run();
    const read = dealRequests().length;
    await sync([one.listener, other.listener]);
    expect(dealRequests().length - read).toBe(0);
  });
});
